import { isEmailVouched } from "./verified-email.js";
import { omit } from "../../utils/lodash-es-used.js";
import { useLogger } from "../../logger/index.js";
import { IDENTITIES_COLLECTION, fetchIdentityById, fetchIdentityByKindValue } from "./stored-user-identities.js";
import { fetchEmailByAddress, isAddressProven } from "./stored-user-emails.js";
import emitter_default from "../../emitter.js";
import { SettingsService } from "../../services/settings.js";
import { readReauthenticationTtl } from "./reauthentication.js";
import { transactionEmittingActions } from "../../utils/transaction-emitting-actions.js";
import { recordAuthEvents } from "../../services/auth-events.js";
import { listPasswordProviderNames } from "./provider-labels.js";
import { listAccountProviders } from "./account-logins.js";
import { AddressNotProvidedError, AddressNotVouchedError } from "./address-errors.js";
import { createHeldAddressError, flagRenamedAddressContact, mailLinkedIdentity, recordClaimAndCreateHeldAddressError, writeProvenAddress } from "../../services/proven-addresses.js";
import { systemIdentitiesService } from "../../services/user-identities.js";
import { UsersService, activateRegisteredUser, readPublicRegistrationOrRefuse, removeSquattedAccess } from "../../services/users.js";
import { ErrorCode, ForbiddenError, InvalidCredentialsError, InvalidProviderError, ReauthenticationRequiredError, RecordNotUniqueError, UserSuspendedError, isDirectusError } from "@directus/errors";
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
/** 302 B: who the auth events of a login name, no user before it found one */
function toEventContext(context, userId) {
	return {
		knex: context.knex,
		schema: context.schema,
		requester: {
			user: userId,
			ip: context.ip ?? null
		},
		bypassEmitAction: context.bypassEmitAction
	};
}
/**
* The identity a provider sent, found, linked or registered as the flow's
* purpose asks.
*/
async function resolveSsoIdentity(protocolContext, ssoProfile, options) {
	const context = {
		...protocolContext,
		ip: options.ip ?? null
	};
	if (options.purpose === "register") return await registerSsoAccount(context, ssoProfile);
	if (options.purpose === "link") {
		if (options.accountUserId === null) throw new Error("A link names the account it adds the identity to");
		return await linkSsoIdentity(context, ssoProfile, options.accountUserId);
	}
	if (options.purpose === "reauthenticate") {
		if (options.accountUserId === null) throw new Error("A reauthenticate names the account it proves");
		return await reauthenticateSsoIdentity(context, ssoProfile, options.accountUserId);
	}
	return await loginSsoIdentity(context, ssoProfile);
}
/**
* 155 A: any identity that logs the session's account in proves its user
* again, when the provider logged the person in within REAUTHENTICATION_TTL.
* 4 A: a provider that sends no `auth_time` proves nothing, whatever its
* `prompt=login`: an OAuth2 one never does, Google ignores it.
*
* @throws InvalidCredentialsError when the identity is another account's, or
* the provider's login is older than REAUTHENTICATION_TTL
* @throws ReauthenticationRequiredError when the provider sends no `auth_time`
*/
async function reauthenticateSsoIdentity(context, ssoProfile, reauthenticateUserId) {
	if ((await fetchSsoIdentity(context, ssoProfile))?.user !== reauthenticateUserId) {
		useLogger().warn(`${ssoProfile.logPrefix} The identity is not one of the account ${JSON.stringify(reauthenticateUserId)}`);
		throw new InvalidCredentialsError();
	}
	const knownIdentity = await loginSsoIdentity(context, ssoProfile);
	if (ssoProfile.authTime === void 0) throw new ReauthenticationRequiredError();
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
* @throws AddressNotProvidedError when the provider sends no address
* @throws AddressNotVouchedError when it sends one it did not verify
*/
async function readProvenAddress(context, ssoProfile) {
	const { provider, email } = ssoProfile;
	if (email && isEmailVouched(ssoProfile.emailVerifiedClaim)) return email;
	if (!ssoProfile.requireVerifiedEmail) return null;
	if (!email) {
		useLogger().warn(`${ssoProfile.logPrefix} Provider ${JSON.stringify(provider)} sent no email for the scope ${JSON.stringify(ssoProfile.scope)}`);
		throw new AddressNotProvidedError({ provider });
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
async function linkSsoIdentity(context, ssoProfile, accountUserId) {
	await refuseInactiveUser(context, accountUserId);
	const provenAddress = await readProvenAddress(context, ssoProfile);
	const knownIdentity = await fetchSsoIdentity(context, ssoProfile);
	if (knownIdentity && knownIdentity.user !== accountUserId) throw new RecordNotUniqueError({
		collection: IDENTITIES_COLLECTION,
		field: "value",
		value: null
	});
	const addressRow = provenAddress === null ? void 0 : await fetchEmailByAddress(context.knex, provenAddress);
	if (addressRow && addressRow.user !== accountUserId) {
		if (await isAddressProven(context.knex, addressRow.id)) throw await createHeldAddressError(context, addressRow);
		throw await recordClaimAndCreateHeldAddressError(toEventContext(context, accountUserId), addressRow, {
			takeBackTo: accountUserId,
			canRegister: false,
			identity: {
				kind: ssoProfile.provider,
				value: ssoProfile.identifier
			}
		});
	}
	if (knownIdentity) return await updateSsoIdentity(context, ssoProfile, knownIdentity, provenAddress);
	return await transactionEmittingActions(context.knex, async (trx, bypassEmitAction) => {
		const trxContext = {
			...context,
			knex: trx,
			bypassEmitAction
		};
		const createdIdentity = await createAccountIdentity(trxContext, ssoProfile, accountUserId, provenAddress);
		await recordAuthEvents(toEventContext(trxContext, accountUserId), [{
			event: "identity_link",
			address: provenAddress,
			to_user: accountUserId
		}]);
		return createdIdentity;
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
		const createAccount = async (trx, bypassEmitAction) => {
			const trxContext = {
				...context,
				knex: trx,
				bypassEmitAction
			};
			const userId = await new UsersService(trxContext).createOne({
				...omit(createdPayload, IDENTITY_PAYLOAD_KEYS),
				...accountAddress !== null && { emails: [{
					address: accountAddress,
					contact: true
				}] },
				identities: [{
					kind: ssoProfile.provider,
					value: identityValue,
					auth_data: createdPayload["auth_data"] ?? null,
					user_info: toStoredUserInfo(ssoProfile.userInfo),
					scope: ssoProfile.scope
				}]
			}, { bypassEmitAction });
			const createdIdentity = await fetchIdentityByKindValue(trx, ssoProfile.provider, identityValue);
			if (!createdIdentity) throw new Error(`The user ${JSON.stringify(userId)} was created without its identity`);
			if (accountAddress === null) return createdIdentity;
			await systemIdentitiesService(trxContext).updateOne(createdIdentity.id, { email: await writeProvenAddress(toEventContext(trxContext, userId), userId, accountAddress, ssoProfile.provider) }, { bypassEmitAction });
			await recordAuthEvents(toEventContext(trxContext, userId), [{
				event: "address_register",
				address: accountAddress,
				to_user: userId
			}]);
			return await fetchIdentityById(trx, createdIdentity.id);
		};
		return await transactionEmittingActions(context.knex, createAccount);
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
* that account proved it too. 469 A: or when it is the account's contact
* address, as a reset would. Undefined when no account holds it.
*
* @throws UserSuspendedError when that account is not active, nor unverified
* on its contact address
* @throws AddressOnOtherAccountError when it holds the address unverified, not
* as its contact address, or behind a TFA or another login
*/
async function joinAccountByAddress(context, ssoProfile, provenAddress) {
	const addressRow = provenAddress === null ? void 0 : await fetchEmailByAddress(context.knex, provenAddress);
	if (provenAddress === null || addressRow === void 0) return;
	const addressProven = await isAddressProven(context.knex, addressRow.id);
	const resetByVouch = !addressProven && await isResettableByVouch(context, addressRow);
	if (!addressProven && !resetByVouch) {
		const offeredAccount = await readOfferedAccount(context, ssoProfile, provenAddress);
		throw await recordClaimAndCreateHeldAddressError(toEventContext(context, null), addressRow, {
			canRegister: offeredAccount !== null,
			identity: {
				kind: ssoProfile.provider,
				value: ssoProfile.identifier,
				...offeredAccount !== null && { account: offeredAccount }
			}
		});
	}
	await refuseInactiveUser(context, addressRow.user, resetByVouch ? ["active", "unverified"] : ["active"]);
	const joinedIdentity = await transactionEmittingActions(context.knex, async (trx, bypassEmitAction) => {
		const trxContext = {
			...context,
			knex: trx,
			bypassEmitAction
		};
		if (resetByVouch) await resetVouchedAccount(trxContext, addressRow);
		const createdIdentity = await createAccountIdentity(trxContext, ssoProfile, addressRow.user, provenAddress);
		await recordAuthEvents(toEventContext(trxContext, addressRow.user), [{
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
* The fields of the new account an address proof offers, null when public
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
async function refuseInactiveUser(context, userId, allowedStatuses = ["active"]) {
	const userRow = await context.knex.select("status").from("directus_users").where("id", userId).first();
	if (userRow === void 0 || !allowedStatuses.includes(userRow.status)) throw new UserSuspendedError();
}
/**
* 469 A: the reset mail goes to the contact address, verified or not, so a
* provider vouching for it proves the inbox that mail would reach. Not past
* an OTP, nor past another login the reset lets go first (173.3 A).
*/
async function isResettableByVouch(context, addressRow) {
	if (!addressRow.contact) return false;
	const accountRow = await context.knex.select("tfa_secret").from("directus_users").where("id", addressRow.user).first();
	if (accountRow === void 0 || accountRow.tfa_secret !== null) return false;
	const passwordProviderNames = listPasswordProviderNames();
	return (await listAccountProviders(context.knex, addressRow.user)).every((providerName) => {
		return passwordProviderNames.includes(providerName);
	});
}
/**
* 469 A, 325 A: whoever registered the address unproven keeps no way in. The
* password goes, and with it every session; the account turns active.
*/
async function resetVouchedAccount(trxContext, addressRow) {
	const { bypassEmitAction } = trxContext;
	await new UsersService(trxContext).updateOne(addressRow.user, { password: null }, { bypassEmitAction });
	await activateRegisteredUser(trxContext, addressRow.user);
	await removeSquattedAccess(toEventContext(trxContext, addressRow.user), null, {
		id: addressRow.user,
		email: addressRow.address
	});
}
async function fetchSsoIdentity(context, ssoProfile) {
	return await fetchIdentityByKindValue(context.knex, ssoProfile.provider, ssoProfile.identifier);
}
/** Adds the profile's identity to an account that exists already */
async function createAccountIdentity(trxContext, ssoProfile, userId, provenAddress) {
	const { bypassEmitAction } = trxContext;
	const updatedPayload = await emitAuthUpdate(trxContext, ssoProfile);
	const identityId = await systemIdentitiesService(trxContext).createOne({
		user: userId,
		kind: ssoProfile.provider,
		value: ssoProfile.identifier,
		email: provenAddress === null ? null : await writeProvenAddress(toEventContext(trxContext, userId), userId, provenAddress, ssoProfile.provider),
		auth_data: updatedPayload["auth_data"] ?? null,
		user_info: toStoredUserInfo(ssoProfile.userInfo),
		scope: ssoProfile.scope
	}, { bypassEmitAction });
	await updateUserFields(trxContext, userId, updatedPayload);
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
	return Object.fromEntries(Object.entries(claimValue).filter(([claimKey]) => {
		return !TOKEN_CLAIM_KEYS.includes(claimKey.split(".").at(-1));
	}).map(([claimKey, nestedValue]) => {
		return [claimKey, withoutTokenClaims(nestedValue)];
	}));
}
async function updateSsoIdentity(context, ssoProfile, knownIdentity, provenAddress) {
	const updatedPayload = await emitAuthUpdate(context, ssoProfile);
	await transactionEmittingActions(context.knex, async (trx, bypassEmitAction) => {
		await writeKnownIdentity({
			...context,
			knex: trx,
			bypassEmitAction
		}, ssoProfile, knownIdentity, provenAddress, updatedPayload);
	});
	return await fetchIdentityById(context.knex, knownIdentity.id);
}
async function writeKnownIdentity(trxContext, ssoProfile, knownIdentity, provenAddress, updatedPayload) {
	const { bypassEmitAction } = trxContext;
	await updateUserFields(trxContext, knownIdentity.user, updatedPayload);
	const identityFields = {
		user_info: toStoredUserInfo(ssoProfile.userInfo),
		scope: ssoProfile.scope
	};
	if (updatedPayload["auth_data"] !== void 0) identityFields.auth_data = updatedPayload["auth_data"];
	const addressId = provenAddress === null ? null : await writeLoginAddress(trxContext, ssoProfile, knownIdentity.user, provenAddress);
	if (addressId !== null && addressId !== knownIdentity.email) identityFields.email = addressId;
	await systemIdentitiesService(trxContext).updateOne(knownIdentity.id, identityFields, { bypassEmitAction });
	if (identityFields.email !== void 0 && typeof knownIdentity.email === "string") await flagRenamedAddressContact(trxContext, knownIdentity.email, addressId);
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
	return await writeProvenAddress(toEventContext(context, userId), userId, provenAddress, ssoProfile.provider);
}
async function emitAuthUpdate(context, ssoProfile) {
	return await emitter_default.emitFilter("auth.update", ssoProfile.updatePayload, ssoProfile.hookMeta, {
		database: context.knex,
		schema: context.schema,
		accountability: null
	});
}
/**
* 2: a provider maps the role at the register only, a login or a link never
* rewrites it. This may change with PR #749 (multi-role users).
*/
async function updateUserFields(context, userId, updatedPayload) {
	const userFields = omit(updatedPayload, [...IDENTITY_PAYLOAD_KEYS, "role"]);
	if (Object.values(userFields).some((fieldValue) => fieldValue !== void 0)) await new UsersService({
		knex: context.knex,
		schema: context.schema
	}).updateOne(userId, userFields, { bypassEmitAction: context.bypassEmitAction });
}
/**
* The refresh token a provider rotated on a session refresh.
*/
async function updateIdentityAuthData(context, identityId, authData) {
	await systemIdentitiesService(context).updateOne(identityId, { auth_data: authData });
}

//#endregion
export { linkSsoIdentity, loginSsoIdentity, reauthenticateSsoIdentity, registerSsoAccount, resolveSsoIdentity, toStoredUserInfo, updateIdentityAuthData };