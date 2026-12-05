import { isEmailVouched } from "./verified-email.js";
import { omit } from "../../utils/lodash-es-used.js";
import { useLogger } from "../../logger/index.js";
import { EMAIL_IDENTITY_KIND, IDENTITIES_COLLECTION, fetchIdentityById, fetchIdentityByKindValue } from "./user-identities.js";
import { transaction } from "../../utils/transaction.js";
import emitter_default from "../../emitter.js";
import { getCache } from "../../cache.js";
import { flushResponseCacheAfterCommit } from "../../utils/clear-caches-after-commit.js";
import { UserIdentitiesService } from "../../services/user-identities.js";
import { UsersService, readPublicRegistrationOrRefuse } from "../../services/users.js";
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
	return await loginSsoIdentity(context, ssoProfile);
}
/**
* Point 26 C: the login callback finds the identity, and never writes one.
*
* @throws InvalidCredentialsError when no account holds the identity
*/
async function loginSsoIdentity(context, ssoProfile) {
	const knownIdentity = await fetchIdentityByKindValue(context.knex, ssoProfile.provider, ssoProfile.identifier);
	if (!knownIdentity) {
		useLogger().warn(`${ssoProfile.logPrefix} No user holds this identity of provider ${JSON.stringify(ssoProfile.provider)}`);
		throw new InvalidCredentialsError();
	}
	return await updateSsoIdentity(context, ssoProfile, knownIdentity);
}
/**
* Point 5 A: a link adds its own identity to the session's account, and only
* it. Point 25 A: `auth.update` runs, the role aside (21 A).
*
* @throws UserSuspendedError when the account is not active (point 38 A)
* @throws RecordNotUniqueError when another account holds the identity
*/
async function linkSsoIdentity(context, ssoProfile, linkUserId) {
	if ((await context.knex.select("status").from("directus_users").where("id", linkUserId).first())?.status !== "active") throw new UserSuspendedError();
	const knownIdentity = await fetchIdentityByKindValue(context.knex, ssoProfile.provider, ssoProfile.identifier);
	if (knownIdentity && knownIdentity.user !== linkUserId) throw new RecordNotUniqueError({
		collection: IDENTITIES_COLLECTION,
		field: "value",
		value: null
	});
	if (knownIdentity) return await updateSsoIdentity(context, ssoProfile, knownIdentity);
	const updatedPayload = await emitAuthUpdate(context, ssoProfile);
	return await transaction(context.knex, async (trx) => {
		const trxContext = {
			knex: trx,
			schema: context.schema
		};
		const identityId = await systemIdentitiesService(trxContext).createOne({
			user: linkUserId,
			kind: ssoProfile.provider,
			value: ssoProfile.identifier,
			verified: true,
			primary: false,
			email: toVouchedEmail(ssoProfile),
			auth_data: updatedPayload["auth_data"] ?? null,
			user_info: toStoredUserInfo(ssoProfile.userInfo),
			scope: ssoProfile.scope
		});
		await updateUserFields(trxContext, linkUserId, updatedPayload, false);
		return await fetchIdentityById(trx, identityId);
	});
}
/**
* Point 31 B: the register callback creates the account and its first
* identity, the provider's, and no email identity (2 A).
*
* @throws ForbiddenError when public registration is closed for the provider,
* or the address fails `public_registration_email_filter`
* @throws InvalidCredentialsError when the provider's email is unverified
* @throws InvalidProviderError when the identity or the provider's email is
* held by another account
*/
async function registerSsoAccount(context, ssoProfile) {
	const logger = useLogger();
	const settings = await readPublicRegistrationOrRefuse(context, ssoProfile.allowPublicRegistration);
	if (ssoProfile.emailUnverified) {
		logger.warn(`${ssoProfile.logPrefix} Unverified email can't create a user for provider ${JSON.stringify(ssoProfile.provider)}`);
		throw new InvalidCredentialsError();
	}
	const createPayload = {
		...ssoProfile.createPayload,
		role: ssoProfile.createPayload["role"] ?? settings.public_registration_role
	};
	const createdPayload = await emitter_default.emitFilter("auth.create", createPayload, ssoProfile.hookMeta, {
		database: context.knex,
		schema: context.schema,
		accountability: null
	});
	const createdEmail = createdPayload["email"];
	const accountEmail = typeof createdEmail === "string" && createdEmail !== "" ? createdEmail : null;
	const emailFilter = settings.public_registration_email_filter;
	const filteredInput = {
		email: accountEmail,
		email_verified: isEmailVouched(ssoProfile.emailVerifiedClaim)
	};
	if (emailFilter && validatePayload(emailFilter, filteredInput).length !== 0) throw new ForbiddenError({ reason: "Invalid payload" });
	if (accountEmail !== null && await fetchIdentityByKindValue(context.knex, EMAIL_IDENTITY_KIND, accountEmail)) {
		logger.warn(`${ssoProfile.logPrefix} Failed to register user. Email held by another user for provider ${JSON.stringify(ssoProfile.provider)}`);
		throw new InvalidProviderError();
	}
	const identityValue = typeof createdPayload["external_identifier"] === "string" ? createdPayload["external_identifier"] : ssoProfile.identifier;
	try {
		return await transaction(context.knex, async (trx) => {
			const userId = await new UsersService({
				knex: trx,
				schema: context.schema
			}).createOne({
				...omit(createdPayload, IDENTITY_PAYLOAD_KEYS),
				identities: [{
					kind: ssoProfile.provider,
					value: identityValue,
					verified: true,
					primary: true,
					email: accountEmail,
					auth_data: createdPayload["auth_data"] ?? null,
					user_info: toStoredUserInfo(ssoProfile.userInfo),
					scope: ssoProfile.scope
				}]
			});
			const createdIdentity = await fetchIdentityByKindValue(trx, ssoProfile.provider, identityValue);
			if (!createdIdentity) throw new Error(`The user ${JSON.stringify(userId)} was created without its identity`);
			return createdIdentity;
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
async function updateSsoIdentity(context, ssoProfile, knownIdentity) {
	const updatedPayload = await emitAuthUpdate(context, ssoProfile);
	const isAccountCreatorIdentity = await isOldestIdentity(context, knownIdentity);
	await updateUserFields(context, knownIdentity.user, updatedPayload, isAccountCreatorIdentity);
	const identityFields = {
		email: toVouchedEmail(ssoProfile),
		user_info: toStoredUserInfo(ssoProfile.userInfo),
		scope: ssoProfile.scope
	};
	if (updatedPayload["auth_data"] !== void 0) identityFields.auth_data = updatedPayload["auth_data"];
	await systemIdentitiesService(context).updateOne(knownIdentity.id, identityFields);
	if (knownIdentity.email !== identityFields.email) await flushResponseCacheAfterCommit(context.knex, getCache().cache);
	return await fetchIdentityById(context.knex, knownIdentity.id);
}
/**
* 93 B': the address a link or a login stores on its row. One the provider
* does not vouch for is dropped while REQUIRE_VERIFIED_EMAIL is on, so a
* `$CURRENT_USER.identities.email` filter never matches an unproven claim.
*/
function toVouchedEmail(ssoProfile) {
	if (ssoProfile.emailUnverified) return null;
	return ssoProfile.email ?? null;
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
/**
* Null accountability: the sync writes no activity and no revision, and
* `auth_data` stays out of `directus_revisions`.
*/
function systemIdentitiesService(context) {
	return new UserIdentitiesService({
		knex: context.knex,
		schema: context.schema,
		accountability: null
	});
}

//#endregion
export { linkSsoIdentity, loginSsoIdentity, registerSsoAccount, resolveSsoIdentity, toStoredUserInfo, updateIdentityAuthData };