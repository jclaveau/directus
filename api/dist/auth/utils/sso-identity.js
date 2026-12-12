import { isEmailVouched } from "./verified-email.js";
import { omit } from "../../utils/lodash-es-used.js";
import { useLogger } from "../../logger/index.js";
import { fetchEmailByAddress } from "./user-emails.js";
import { transaction } from "../../utils/transaction.js";
import emitter_default from "../../emitter.js";
import { IDENTITIES_COLLECTION, fetchIdentityById, fetchIdentityByKindValue } from "./user-identities.js";
import { SettingsService } from "../../services/settings.js";
import { readReauthenticationTtl } from "./reauthentication.js";
import { recordAuthEvents } from "../../services/auth-events.js";
import { AddressNotSentError, AddressNotVouchedError } from "./address-errors.js";
import { systemIdentitiesService } from "../../services/user-identities.js";
import { UsersService, readPublicRegistrationOrRefuse } from "../../services/users.js";
import { claimHeldAddress, describeHeldAddress, mailLinkedIdentity, writeProvenAddress } from "./proven-addresses.js";
import { ErrorCode, ForbiddenError, InvalidCredentialsError, InvalidProviderError, RecordNotUniqueError, UserSuspendedError, isDirectusError } from "@directus/errors";
import { validatePayload } from "@directus/utils";

//#region src/auth/utils/sso-identity.ts
/**
* The keys of the `auth.create` / `auth.update` hook payloads that land on the
* identity rows, not on `directus_users`: the payloads keep their pre-identity
* shape so the hooks extensions already register keep working.
*/
const IDENTITY_PAYLOAD_KEYS = [
	"provider",
	"external_identifier",
	"email",
	"auth_data"
];
const TOKEN_CLAIM_KEYS = [
	"access_token",
	"id_token",
	"refresh_token",
	"accessToken",
	"idToken",
	"refreshToken"
];
/**
* The identity a provider sent, found, linked or registered as the flow's
* purpose asks.
*/
async function resolveSsoIdentity(context, ssoProfile, options) {
	if (options.purpose === "register") return await registerSsoAccount(context, ssoProfile);
	if (options.purpose === "link") {
		if (options.linkUserId === null) throw new Error("A link names the account it adds the identity to");
		return await linkSsoIdentity(context, ssoProfile, options.linkUserId);
	}
	if (options.purpose === "reauthenticate") {
		if (options.linkUserId === null) throw new Error("A reauthenticate names the account it proves");
		return await reauthenticateSsoIdentity(context, ssoProfile, options.linkUserId);
	}
	return await loginSsoIdentity(context, ssoProfile);
}
/**
* 155 A: any identity that logs the session's account in proves its user
* again, when the provider logged the person in within REAUTHENTICATION_TTL.
* A provider that sends no `auth_time` is trusted with its `prompt=login`.
*
* @throws InvalidCredentialsError when the identity is another account's, or
* the provider's login is older than REAUTHENTICATION_TTL
*/
async function reauthenticateSsoIdentity(context, ssoProfile, reauthenticateUserId) {
	if ((await fetchSsoIdentity(context, ssoProfile))?.user !== reauthenticateUserId) {
		useLogger().warn(`${ssoProfile.logPrefix} The identity is not one of the account ${JSON.stringify(reauthenticateUserId)}`);
		throw new InvalidCredentialsError();
	}
	const knownIdentity = await loginSsoIdentity(context, ssoProfile);
	if (ssoProfile.authTime === void 0) {
		useLogger().warn(`${ssoProfile.logPrefix} No auth_time: the fresh login is not checked`);
		return knownIdentity;
	}
	if (ssoProfile.authTime * 1e3 < Date.now() - readReauthenticationTtl()) {
		useLogger().warn(`${ssoProfile.logPrefix} The provider's login at auth_time ${JSON.stringify(ssoProfile.authTime)} is older than REAUTHENTICATION_TTL`);
		throw new InvalidCredentialsError();
	}
	return knownIdentity;
}
/**
* 177.2 A, 181 A: the address a login proves, the one its provider verified.
* An unverified address counts as none, and none is refused while the
* provider's REQUIRE_VERIFIED_EMAIL is on, its default.
*
* @throws AddressNotSentError when the provider sends no address
* @throws AddressNotVouchedError when it sends one it did not verify
*/
async function readProvenAddress(context, ssoProfile) {
	const { provider, email } = ssoProfile;
	if (email && isEmailVouched(ssoProfile.emailVerifiedClaim)) return email;
	if (!ssoProfile.requireVerifiedEmail) return null;
	if (!email) {
		useLogger().warn(`${ssoProfile.logPrefix} Provider ${JSON.stringify(provider)} sent no email for the scope ${JSON.stringify(ssoProfile.scope)}`);
		throw new AddressNotSentError({ provider });
	}
	const settings = await new SettingsService(context).readSingleton({ fields: ["public_registration"] });
	throw new AddressNotVouchedError({
		provider,
		address: email,
		publicRegistration: Boolean(settings["public_registration"])
	});
}
/**
* Point 26 C: the login callback finds the identity. 173.2.1 A: one no account
* holds joins the account holding its address.
*
* @throws InvalidCredentialsError when no account holds the identity nor its
* address
* @throws AddressOnOtherAccountError when the account holds it unverified
*/
async function loginSsoIdentity(context, ssoProfile) {
	const provenAddress = await readProvenAddress(context, ssoProfile);
	const knownIdentity = await fetchSsoIdentity(context, ssoProfile);
	if (knownIdentity) return await updateSsoIdentity(context, ssoProfile, knownIdentity, provenAddress);
	const joinedIdentity = await joinAccountByAddress(context, ssoProfile, provenAddress);
	if (joinedIdentity) return joinedIdentity;
	useLogger().warn(`${ssoProfile.logPrefix} No user holds this identity of provider ${JSON.stringify(ssoProfile.provider)}`);
	throw new InvalidCredentialsError();
}
/**
* Point 5 A: a link adds its identity to the session's account, with the
* address it proves (168 A). Point 25 A: `auth.update` runs, the role aside
* (21 A).
*
* @throws UserSuspendedError when the account is not active (point 38 A)
* @throws RecordNotUniqueError when another account holds the identity
* @throws AddressOnOtherAccountError when another account holds the address
*/
async function linkSsoIdentity(context, ssoProfile, linkUserId) {
	await refuseInactiveUser(context, linkUserId);
	const provenAddress = await readProvenAddress(context, ssoProfile);
	const knownIdentity = await fetchSsoIdentity(context, ssoProfile);
	if (knownIdentity && knownIdentity.user !== linkUserId) throw new RecordNotUniqueError({
		collection: IDENTITIES_COLLECTION,
		field: "value",
		value: null
	});
	const addressRow = provenAddress === null ? void 0 : await fetchEmailByAddress(context.knex, provenAddress);
	if (addressRow && addressRow.user !== linkUserId) {
		if (addressRow.verified) throw await describeHeldAddress(context, addressRow);
		throw await claimHeldAddress(context, addressRow, {
			moveTo: linkUserId,
			canRegister: false,
			identity: {
				kind: ssoProfile.provider,
				value: ssoProfile.identifier
			}
		});
	}
	if (knownIdentity) return await updateSsoIdentity(context, ssoProfile, knownIdentity, provenAddress);
	return await transaction(context.knex, async (trx) => {
		return await createAccountIdentity({
			knex: trx,
			schema: context.schema
		}, ssoProfile, linkUserId, provenAddress);
	});
}
/**
* Point 31 B: the register callback creates the account, its first identity,
* the provider's, and the address it proved. 173.2.1 A: an address another
* account holds logs in to that account.
*
* @throws ForbiddenError when public registration is closed for the provider,
* or the address fails `public_registration_email_filter`
* @throws AddressOnOtherAccountError when an account holds the address
* unverified
* @throws InvalidProviderError when another account holds the identity
*/
async function registerSsoAccount(context, ssoProfile) {
	const logger = useLogger();
	const settings = await readPublicRegistrationOrRefuse(context, ssoProfile.allowPublicRegistration);
	const provenAddress = await readProvenAddress(context, ssoProfile);
	if (await fetchSsoIdentity(context, ssoProfile)) {
		logger.warn(`${ssoProfile.logPrefix} Failed to register user. User not unique`);
		throw new InvalidProviderError();
	}
	const joinedIdentity = await joinAccountByAddress(context, ssoProfile, provenAddress);
	if (joinedIdentity) return joinedIdentity;
	const createdPayload = await buildRegisteredAccount(context, ssoProfile, settings, provenAddress);
	const createdEmail = createdPayload["email"];
	const accountAddress = typeof createdEmail === "string" && createdEmail !== "" ? createdEmail : null;
	const identityValue = typeof createdPayload["external_identifier"] === "string" ? createdPayload["external_identifier"] : ssoProfile.identifier;
	try {
		return await transaction(context.knex, async (trx) => {
			const trxContext = {
				knex: trx,
				schema: context.schema
			};
			const userId = await new UsersService(trxContext).createOne({
				...omit(createdPayload, IDENTITY_PAYLOAD_KEYS),
				...accountAddress !== null && { emails: [{
					address: accountAddress,
					primary: true,
					verified: true
				}] },
				identities: [{
					kind: ssoProfile.provider,
					value: identityValue,
					auth_data: createdPayload["auth_data"] ?? null,
					user_info: toStoredUserInfo(ssoProfile.userInfo),
					scope: ssoProfile.scope
				}]
			});
			const createdIdentity = await fetchIdentityByKindValue(trx, ssoProfile.provider, identityValue);
			if (!createdIdentity) throw new Error(`The user ${JSON.stringify(userId)} was created without its identity`);
			if (accountAddress === null) return createdIdentity;
			await systemIdentitiesService(trxContext).updateOne(createdIdentity.id, { email: await writeProvenAddress(trxContext, userId, accountAddress) });
			await recordAuthEvents(trxContext, [{
				event: "address_register",
				address: accountAddress,
				to_user: userId
			}]);
			return await fetchIdentityById(trx, createdIdentity.id);
		});
	} catch (error) {
		if (isDirectusError(error, ErrorCode.RecordNotUnique)) {
			logger.warn(error, `${ssoProfile.logPrefix} Failed to register user. User not unique`);
			throw new InvalidProviderError();
		}
		throw error;
	}
}
/**
* The fields of a new account, as the `auth.create` hook leaves them.
*
* @throws ForbiddenError when its address fails
* `public_registration_email_filter`
*/
async function buildRegisteredAccount(context, ssoProfile, settings, provenAddress) {
	const createPayload = {
		...ssoProfile.createPayload,
		email: provenAddress ?? void 0,
		role: ssoProfile.createPayload["role"] ?? settings.public_registration_role
	};
	const createdPayload = await emitter_default.emitFilter("auth.create", createPayload, ssoProfile.hookMeta, {
		database: context.knex,
		schema: context.schema,
		accountability: null
	});
	const emailFilter = settings.public_registration_email_filter;
	const filteredInput = {
		email: createdPayload["email"] || null,
		email_verified: Boolean(createdPayload["email"])
	};
	if (emailFilter && validatePayload(emailFilter, filteredInput).length !== 0) throw new ForbiddenError({ reason: "Invalid payload" });
	return createdPayload;
}
/**
* 173.2.1 A: the identity joins the account holding its proven address, when
* that account proved it too. Undefined when no account holds it.
*
* @throws UserSuspendedError when that account is not active
* @throws AddressOnOtherAccountError when it holds the address unverified
*/
async function joinAccountByAddress(context, ssoProfile, provenAddress) {
	const addressRow = provenAddress === null ? void 0 : await fetchEmailByAddress(context.knex, provenAddress);
	if (provenAddress === null || addressRow === void 0) return;
	if (!addressRow.verified) {
		const account = await readOfferedAccount(context, ssoProfile, provenAddress);
		throw await claimHeldAddress(context, addressRow, {
			canRegister: account !== null,
			identity: {
				kind: ssoProfile.provider,
				value: ssoProfile.identifier,
				...account !== null && { account }
			}
		});
	}
	await refuseInactiveUser(context, addressRow.user);
	const joinedIdentity = await transaction(context.knex, async (trx) => {
		const trxContext = {
			knex: trx,
			schema: context.schema
		};
		const createdIdentity = await createAccountIdentity(trxContext, ssoProfile, addressRow.user, provenAddress);
		await recordAuthEvents(trxContext, [{
			event: "identity_link",
			address: provenAddress,
			to_user: addressRow.user
		}]);
		return createdIdentity;
	});
	await mailLinkedIdentity(context, addressRow.user, {
		provider: ssoProfile.provider,
		address: provenAddress
	});
	return joinedIdentity;
}
/**
* The fields of the new account a pending proof offers, null when public
* registration refuses it. No token: the browser can read them.
*/
async function readOfferedAccount(context, ssoProfile, provenAddress) {
	try {
		return omit(await buildRegisteredAccount(context, ssoProfile, await readPublicRegistrationOrRefuse(context, ssoProfile.allowPublicRegistration), provenAddress), IDENTITY_PAYLOAD_KEYS);
	} catch (error) {
		if (isDirectusError(error, ErrorCode.Forbidden)) return null;
		throw error;
	}
}
async function refuseInactiveUser(context, userId) {
	if ((await context.knex.select("status").from("directus_users").where("id", userId).first())?.status !== "active") throw new UserSuspendedError();
}
async function fetchSsoIdentity(context, ssoProfile) {
	return await fetchIdentityByKindValue(context.knex, ssoProfile.provider, ssoProfile.identifier);
}
/** Adds the profile's identity to an account that exists already */
async function createAccountIdentity(trxContext, ssoProfile, userId, provenAddress) {
	const updatedPayload = await emitAuthUpdate(trxContext, ssoProfile);
	const identityId = await systemIdentitiesService(trxContext).createOne({
		user: userId,
		kind: ssoProfile.provider,
		value: ssoProfile.identifier,
		email: provenAddress === null ? null : await writeProvenAddress(trxContext, userId, provenAddress),
		auth_data: updatedPayload["auth_data"] ?? null,
		user_info: toStoredUserInfo(ssoProfile.userInfo),
		scope: ssoProfile.scope
	});
	await updateUserFields(trxContext, userId, updatedPayload, false);
	return await fetchIdentityById(trxContext.knex, identityId);
}
/**
* The claims of `userInfo`, never a token at any depth: those stay in the hidden
* `auth_data`.
*/
function toStoredUserInfo(userInfo) {
	if (userInfo === null) return null;
	return withoutTokenClaims(userInfo);
}
function withoutTokenClaims(claimValue) {
	if (Array.isArray(claimValue)) return claimValue.map(withoutTokenClaims);
	if (claimValue === null || typeof claimValue !== "object") return claimValue;
	return Object.fromEntries(Object.entries(omit(claimValue, TOKEN_CLAIM_KEYS)).map(([claimKey, nestedValue]) => {
		return [claimKey, withoutTokenClaims(nestedValue)];
	}));
}
async function updateSsoIdentity(context, ssoProfile, knownIdentity, provenAddress) {
	const updatedPayload = await emitAuthUpdate(context, ssoProfile);
	const isAccountCreatorIdentity = await isOldestIdentity(context, knownIdentity);
	await updateUserFields(context, knownIdentity.user, updatedPayload, isAccountCreatorIdentity);
	const identityFields = {
		user_info: toStoredUserInfo(ssoProfile.userInfo),
		scope: ssoProfile.scope
	};
	if (updatedPayload["auth_data"] !== void 0) identityFields.auth_data = updatedPayload["auth_data"];
	const addressId = provenAddress === null ? null : await writeLoginAddress(context, ssoProfile, knownIdentity.user, provenAddress);
	if (addressId !== null && addressId !== knownIdentity.email) identityFields.email = addressId;
	await systemIdentitiesService(context).updateOne(knownIdentity.id, identityFields);
	return await fetchIdentityById(context.knex, knownIdentity.id);
}
/**
* The address a known identity proves lands on its account, or stays on the
* one holding it: the identity logs in either way, null then.
*/
async function writeLoginAddress(context, ssoProfile, userId, provenAddress) {
	const addressRow = await fetchEmailByAddress(context.knex, provenAddress);
	if (addressRow && addressRow.user !== userId) {
		useLogger().warn(`${ssoProfile.logPrefix} The address of a login of the account ${JSON.stringify(userId)} is on the account ${JSON.stringify(addressRow.user)}: left there`);
		return null;
	}
	return await writeProvenAddress(context, userId, provenAddress);
}
async function emitAuthUpdate(context, ssoProfile) {
	return await emitter_default.emitFilter("auth.update", ssoProfile.updatePayload, ssoProfile.hookMeta, {
		database: context.knex,
		schema: context.schema,
		accountability: null
	});
}
async function updateUserFields(context, userId, updatedPayload, isAccountCreatorIdentity) {
	const userFields = omit(updatedPayload, isAccountCreatorIdentity ? IDENTITY_PAYLOAD_KEYS : [...IDENTITY_PAYLOAD_KEYS, "role"]);
	if (Object.values(userFields).some((fieldValue) => fieldValue !== void 0)) await new UsersService({
		knex: context.knex,
		schema: context.schema
	}).updateOne(userId, userFields);
}
async function isOldestIdentity(context, knownIdentity) {
	return (await context.knex.select("id").from(IDENTITIES_COLLECTION).where("user", knownIdentity.user).orderBy([{
		column: "date_created",
		order: "asc"
	}, {
		column: "id",
		order: "asc"
	}]).first())?.id === knownIdentity.id;
}
/**
* The refresh token a provider rotated on a session refresh.
*/
async function updateIdentityAuthData(context, identityId, authData) {
	await systemIdentitiesService(context).updateOne(identityId, { auth_data: authData });
}

//#endregion
export { linkSsoIdentity, loginSsoIdentity, reauthenticateSsoIdentity, registerSsoAccount, resolveSsoIdentity, toStoredUserInfo, updateIdentityAuthData };