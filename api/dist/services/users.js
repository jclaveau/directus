import { EMAIL_AUTH_PROVIDER } from "../constants.js";
import { chunk, isEmpty } from "../utils/lodash-es-used.js";
import { useLogger } from "../logger/index.js";
import { PRIMARY_IDENTITY_FIELDS } from "../utils/primary-identity-fields.js";
import { EMAIL_IDENTITY_KIND, IDENTITIES_COLLECTION, fetchIdentityByKindValue } from "../auth/utils/user-identities.js";
import { transaction } from "../utils/transaction.js";
import database_default from "../database/index.js";
import emitter_default from "../emitter.js";
import { clearCachesAfterCommit } from "../utils/clear-caches-after-commit.js";
import { processPayload } from "../permissions/modules/process-payload/process-payload.js";
import { transactionHoldingActions } from "../utils/transaction-holding-actions.js";
import { ItemsService } from "./items.js";
import { getSecret } from "../utils/get-secret.js";
import { stall } from "../utils/stall.js";
import { SettingsService } from "./settings.js";
import { verifyJWT } from "../utils/jwt.js";
import { Url } from "../utils/url.js";
import { MailService } from "./mail/index.js";
import { IDENTITY_WRITE_FLOWS_REASON, UNFLAGGED_ACCOUNT_REASON, refuseDoublyFlaggedPrimary, refuseNonBooleanPrimary, refusePrimaryUnflag, refuseUnpatchableIdentityKeys, systemIdentitiesService } from "./user-identities.js";
import { getAuthProviders, isPublicRegistrationOpen } from "../utils/get-auth-providers.js";
import { validateRemainingAdminUsers } from "../permissions/modules/validate-remaining-admin/validate-remaining-admin-users.js";
import { createDefaultAccountability } from "../permissions/utils/create-default-accountability.js";
import isUrlAllowed from "../utils/is-url-allowed.js";
import { useEnv } from "@directus/env";
import { ForbiddenError, InvalidPayloadError, RecordNotUniqueError } from "@directus/errors";
import { UserIntegrityCheckFlag } from "@directus/types";
import { performance } from "node:perf_hooks";
import { getSimpleHash, toArray, validatePayload } from "@directus/utils";
import { FailedValidationError, joiValidationErrorItemToErrorExtensions } from "@directus/validation";
import jwt from "jsonwebtoken";

//#region src/services/users.ts
const env = useEnv();
const logger = useLogger();
const UNLINK_CHUNK_SIZE = 1e4;
/** The keys `directus_users` held before identities: written as identities now */
const IDENTITY_PAYLOAD_KEYS = [
	"email",
	"provider",
	"external_identifier",
	"auth_data"
];
/** Point 28 A: the keys a users payload may send for an identity it creates */
const CREATABLE_IDENTITY_KEYS = [
	"kind",
	"value",
	"primary",
	"verified",
	"date_verified",
	"user_verified"
];
const UNCREATABLE_IDENTITY_REASON = "A new identity takes \"kind\", \"value\", \"primary\", \"verified\", \"date_verified\" and \"user_verified\" only";
/**
* The identity rows a users payload writes nested, in either o2m shape: an
* array (a row with an `id` is updated) or `{ create, update, delete }`.
*/
function toNestedIdentities(data) {
	const nestedPayload = data["identities"];
	if (Array.isArray(nestedPayload)) {
		const identityRows = nestedPayload.filter((identityRow) => {
			return identityRow !== null && typeof identityRow === "object";
		});
		const updatedRows = identityRows.filter((identityRow) => "id" in identityRow);
		const keptIds = nestedPayload.filter((identityRow) => {
			return typeof identityRow === "string" || typeof identityRow === "number";
		});
		return {
			created: identityRows.filter((identityRow) => !("id" in identityRow)),
			updated: updatedRows,
			namedIds: [...keptIds, ...updatedRows.map((identityRow) => identityRow.id)]
		};
	}
	if (nestedPayload !== null && typeof nestedPayload === "object") {
		const updatedRows = toArray(nestedPayload["update"] ?? []);
		return {
			created: toArray(nestedPayload["create"] ?? []),
			updated: updatedRows,
			namedIds: updatedRows.map((identityRow) => identityRow.id)
		};
	}
	return {
		created: [],
		updated: [],
		namedIds: []
	};
}
/**
* Point 28 A: a nested create takes the keys a new identity starts with; an
* `id` would turn it into an update moving that row to the new user.
*/
function refuseUncreatableIdentityKeys(identityRows) {
	if (identityRows.find((identityRow) => {
		return Object.keys(identityRow).some((identityKey) => {
			return !CREATABLE_IDENTITY_KEYS.includes(identityKey);
		});
	}) !== void 0) throw new InvalidPayloadError({ reason: UNCREATABLE_IDENTITY_REASON });
}
function toEmailIdentityValues(identityRows) {
	return identityRows.filter((identityRow) => identityRow.kind === EMAIL_IDENTITY_KIND).map((identityRow) => identityRow.value);
}
var UsersService = class UsersService extends ItemsService {
	constructor(options) {
		super("directus_users", options);
		this.knex = options.knex || database_default();
		this.accountability = options.accountability || null;
		this.schema = options.schema;
	}
	/**
	* Check if the provided password matches the strictness as configured in
	* directus_settings.auth_password_policy
	*/
	async checkPasswordPolicy(passwords) {
		const { auth_password_policy: policyRegExString } = await new SettingsService({
			schema: this.schema,
			knex: this.knex
		}).readSingleton({ fields: ["auth_password_policy"] });
		if (!policyRegExString) return;
		const wrapped = policyRegExString.startsWith("/") && policyRegExString.endsWith("/");
		const regex = new RegExp(wrapped ? policyRegExString.slice(1, -1) : policyRegExString);
		for (const password of passwords) if (!regex.test(password)) throw new FailedValidationError(joiValidationErrorItemToErrorExtensions({
			message: `Provided password doesn't match password policy`,
			path: ["password"],
			type: "custom.pattern.base",
			context: { value: password }
		}));
	}
	/**
	* Clear users' sessions to log them out
	*/
	async clearUserSessions(userKeys, excludeSession) {
		if (excludeSession) await this.knex.from("directus_sessions").whereIn("user", userKeys).andWhereNot("token", "=", excludeSession).delete();
		else await this.knex.from("directus_sessions").whereIn("user", userKeys).delete();
	}
	/**
	* Get basic information of user identified by email
	*/
	async getUserByEmail(email) {
		const emailIdentity = await fetchIdentityByKindValue(this.knex, EMAIL_IDENTITY_KIND, email);
		if (!emailIdentity) return;
		const user = await this.knex.select("id", "role", "status", "password").from("directus_users").where("id", emailIdentity.user).first();
		return user ? {
			...user,
			email: emailIdentity.value,
			emailIdentityId: emailIdentity.id
		} : void 0;
	}
	/**
	* The keys `directus_users` held before identities are refused, never
	* silently dropped: the identity is written itself, nested or by its own
	* endpoints.
	*
	* @throws InvalidPayloadError
	*/
	refuseIdentityKeys(data) {
		const identityKey = IDENTITY_PAYLOAD_KEYS.find((payloadKey) => payloadKey in data);
		if (identityKey !== void 0) throw new InvalidPayloadError({ reason: `Users have no ${JSON.stringify(identityKey)} field: write the identity itself` });
		const computedField = PRIMARY_IDENTITY_FIELDS.find((fieldName) => fieldName in data);
		if (computedField !== void 0) throw new InvalidPayloadError({ reason: `${JSON.stringify(computedField)} of ${JSON.stringify(this.collection)} is computed from the identities: write the primary identity instead` });
	}
	/**
	* Point 28 A: a row a users payload names by id is linked to that user, so
	* a row of another account would move to it. 101 A: the account's primary
	* identity stays flagged.
	*
	* @throws ForbiddenError naming the first row the users don't hold
	* @throws InvalidPayloadError naming the primary identity the payload unflags
	*/
	async refuseForeignNestedIdentities(keys, nestedIdentities) {
		if (nestedIdentities.namedIds.length === 0) return;
		const namedRows = await this.knex.select("id", "user", "primary").from(IDENTITIES_COLLECTION).whereIn("id", nestedIdentities.namedIds);
		const ownedIds = keys.length === 1 ? namedRows.filter((namedRow) => namedRow.user === String(keys[0])).map((namedRow) => namedRow.id) : [];
		const foreignId = nestedIdentities.namedIds.find((namedId) => !ownedIds.includes(String(namedId)));
		if (foreignId !== void 0) throw new ForbiddenError({ reason: `The identity ${JSON.stringify(foreignId)} isn't one of the account's` });
		refusePrimaryUnflag(namedRows, nestedIdentities.updated);
	}
	/**
	* Create URL for inviting users
	*/
	inviteUrl(email, url) {
		const payload = {
			email,
			scope: "invite"
		};
		const token = jwt.sign(payload, getSecret(), {
			expiresIn: env["USER_INVITE_TOKEN_TTL"],
			issuer: "directus"
		});
		return (url ? new Url(url) : new Url(env["PUBLIC_URL"]).addPath("admin", "accept-invite")).setQuery("token", token).toString();
	}
	/**
	* Create multiple new users
	*/
	async createMany(data, opts = {}) {
		const passwords = data.filter((payload) => "password" in payload && payload["password"] !== null).map((payload) => payload["password"]);
		const someActive = data.some((payload) => !("status" in payload) || payload["status"] === "active");
		try {
			for (const payload of data) {
				this.refuseIdentityKeys(payload);
				const nestedIdentities = toNestedIdentities(payload);
				if (nestedIdentities.namedIds.length > 0) throw new InvalidPayloadError({ reason: UNCREATABLE_IDENTITY_REASON });
				this.refuseNonAdminIdentityCreate(nestedIdentities.created);
				if (this.accountability !== null) refuseUncreatableIdentityKeys(nestedIdentities.created);
				refuseNonBooleanPrimary(nestedIdentities.created);
				if (nestedIdentities.created.length === 0) throw new InvalidPayloadError({ reason: "A user needs an identity" });
				refuseDoublyFlaggedPrimary(nestedIdentities.created);
				const [onlyIdentity, ...otherIdentities] = nestedIdentities.created;
				if (otherIdentities.length === 0) onlyIdentity.primary = true;
				else if (!nestedIdentities.created.some(({ primary }) => primary)) throw new InvalidPayloadError({ reason: UNFLAGGED_ACCOUNT_REASON });
			}
			if (passwords.length) await this.checkPasswordPolicy(passwords);
		} catch (err) {
			opts.preMutationError = err;
		}
		if (someActive) {
			opts.userIntegrityCheckFlags = (opts.userIntegrityCheckFlags ?? UserIntegrityCheckFlag.None) | UserIntegrityCheckFlag.UserLimits;
			opts.onRequireUserIntegrityCheck?.(opts.userIntegrityCheckFlags);
		}
		return await new ItemsService(this.collection, {
			schema: this.schema,
			accountability: this.accountability,
			knex: this.knex
		}).createMany(data, opts);
	}
	/**
	* Update users in groups, each group one change applied to the keys it names.
	* Every update entrypoint funnels through here.
	*/
	async updateGroups(groups, opts = {}) {
		for (const { data, keys } of groups) try {
			this.refuseIdentityKeys(data);
			const nestedIdentities = toNestedIdentities(data);
			refuseUnpatchableIdentityKeys(nestedIdentities.updated);
			this.refuseNonAdminIdentityCreate(nestedIdentities.created);
			refuseDoublyFlaggedPrimary([...nestedIdentities.created, ...nestedIdentities.updated]);
			if (this.accountability !== null) refuseUncreatableIdentityKeys(nestedIdentities.created);
			await this.refuseForeignNestedIdentities(keys, nestedIdentities);
			const addedValues = toEmailIdentityValues(nestedIdentities.created);
			if (keys.length > 1 && addedValues.length > 0) throw new RecordNotUniqueError({
				collection: IDENTITIES_COLLECTION,
				field: "value",
				value: null
			});
			if (data["password"]) await this.checkPasswordPolicy([data["password"]]);
			if (data["tfa_secret"] !== void 0) throw new InvalidPayloadError({ reason: `You can't change the "tfa_secret" value manually` });
		} catch (err) {
			opts.preMutationErrorsByKey ??= /* @__PURE__ */ new Map();
			for (const key of keys) if (!opts.preMutationErrorsByKey.has(String(key))) opts.preMutationErrorsByKey.set(String(key), err);
		}
		return await super.updateGroups(groups, opts);
	}
	/** 88 A': a non-admin's identities come from the register, login, invite */
	refuseNonAdminIdentityCreate(createdIdentities) {
		if (this.accountability !== null && this.accountability.admin !== true && createdIdentities.length > 0) throw new InvalidPayloadError({ reason: IDENTITY_WRITE_FLOWS_REASON });
	}
	requiredIntegrityChecks(groups) {
		let integrityCheckFlags = UserIntegrityCheckFlag.None;
		for (const { data } of groups) {
			if ("role" in data) integrityCheckFlags |= UserIntegrityCheckFlag.All;
			if ("status" in data) if (data["status"] === "active") integrityCheckFlags |= UserIntegrityCheckFlag.UserLimits;
			else integrityCheckFlags |= UserIntegrityCheckFlag.All;
		}
		return integrityCheckFlags;
	}
	async applyUpdateSideEffects(groups, opts) {
		for (const { data, keys } of groups) if (data["status"] !== void 0 && data["status"] !== "active") await this.clearUserSessions(keys);
		else if (data["password"] !== void 0) await this.clearUserSessions(keys, this.accountability?.session);
		if (groups.some(({ data }) => "role" in data)) await this.clearCaches(opts);
	}
	/**
	* Delete multiple users by primary key
	*/
	async deleteMany(keys, opts = {}) {
		if (opts?.onRequireUserIntegrityCheck) opts.onRequireUserIntegrityCheck(opts?.userIntegrityCheckFlags ?? UserIntegrityCheckFlag.None);
		else try {
			await validateRemainingAdminUsers({ excludeUsers: keys }, {
				knex: this.knex,
				schema: this.schema
			});
		} catch (err) {
			opts.preMutationError = err;
		}
		opts.mutationTracker ??= this.createMutationTracker();
		const heldActionEvents = [];
		const userReferences = [
			["directus_comments", "user_updated"],
			["directus_notifications", "sender"],
			["directus_versions", "user_updated"]
		];
		await transactionHoldingActions(this.knex, heldActionEvents, async (trx) => {
			if (!opts.preMutationError) for (const [collection, userField] of userReferences) {
				const itemsService = new ItemsService(collection, {
					knex: trx,
					schema: this.schema
				});
				const unlinkedKeys = await itemsService.getKeysByQuery({
					filter: { [userField]: { _in: keys } },
					limit: -1
				}, { emitEvents: false });
				for (const keyChunk of chunk(unlinkedKeys, UNLINK_CHUNK_SIZE)) await itemsService.updateMany(keyChunk, { [userField]: null }, { emitEvents: false });
			}
			await new ItemsService("directus_users", {
				knex: trx,
				schema: this.schema,
				accountability: this.accountability,
				nested: this.nested
			}).deleteMany(keys, {
				...opts,
				bypassEmitAction: opts.bypassEmitAction ?? ((actionEvent) => {
					heldActionEvents.push(actionEvent);
				})
			});
		}, opts.mutationTracker.snapshot());
		const emitting = Promise.all(heldActionEvents.map((actionEvent) => {
			return emitter_default.emitAction(actionEvent.event, actionEvent.meta, actionEvent.context);
		}));
		if (opts.awaitActionHooks !== false) await emitting;
		await this.clearUserSessions(keys);
		return keys;
	}
	async inviteUser(email, role, url, subject) {
		const opts = {};
		try {
			if (url && isUrlAllowed(url, env["USER_INVITE_URL_ALLOW_LIST"]) === false) throw new InvalidPayloadError({ reason: `URL "${url}" can't be used to invite users` });
		} catch (err) {
			opts.preMutationError = err;
		}
		const emails = toArray(email);
		const mailService = new MailService({
			schema: this.schema,
			accountability: this.accountability
		});
		for (const email$1 of emails) {
			const user = await this.getUserByEmail(email$1);
			if (isEmpty(user)) await this.createInvitedUser(email$1, role, opts);
			else if (user.status === "invited" && user.role !== role) await this.updateOne(user.id, { role }, opts);
			else if (opts.preMutationError) throw opts.preMutationError;
			if (isEmpty(user) || user.status === "invited") {
				const subjectLine = subject ?? "You've been invited";
				mailService.send({
					to: user?.email ?? email$1,
					subject: subjectLine,
					template: {
						name: "user-invitation",
						data: {
							url: this.inviteUrl(user?.email ?? email$1, url),
							email: user?.email ?? email$1
						}
					}
				}).catch((error) => {
					logger.error(error, `Could not send user invitation mail`);
				});
			}
		}
	}
	/**
	* 88 A': a non-admin inviter's users create permission checks the role and
	* status; the identity is written past it, which only an invite flow may.
	*/
	async createInvitedUser(email, role, opts) {
		const identityRows = [{
			kind: EMAIL_IDENTITY_KIND,
			value: email,
			primary: true
		}];
		if (this.accountability === null || this.accountability.admin === true) {
			await this.createOne({
				identities: identityRows,
				role,
				status: "invited"
			}, opts);
			return;
		}
		const permittedPayload = await processPayload({
			accountability: this.accountability,
			action: "create",
			collection: "directus_users",
			payload: {
				role,
				status: "invited"
			},
			nested: []
		}, {
			knex: this.knex,
			schema: this.schema
		});
		await new UsersService({
			knex: this.knex,
			schema: this.schema,
			accountability: {
				...this.accountability,
				admin: true
			}
		}).createOne({
			...permittedPayload,
			identities: identityRows
		}, opts);
	}
	async acceptInvite(token, password) {
		const { email, scope } = verifyJWT(token, getSecret());
		if (scope !== "invite") throw new ForbiddenError({ reason: "Not an invite token" });
		const user = await this.getUserByEmail(email);
		if (user?.status !== "invited") throw new InvalidPayloadError({ reason: `Email address ${email} hasn't been invited` });
		await transaction(this.knex, async (trx) => {
			await new UsersService({
				knex: trx,
				schema: this.schema
			}).updateOne(user.id, {
				password,
				status: "active"
			});
			await systemIdentitiesService({
				knex: trx,
				schema: this.schema
			}).updateOne(user.emailIdentityId, { verified: true });
		});
	}
	async registerUser(input) {
		if (input.verification_url && isUrlAllowed(input.verification_url, env["USER_REGISTER_URL_ALLOW_LIST"]) === false) throw new InvalidPayloadError({ reason: `URL "${input.verification_url}" can't be used to verify registered users` });
		const STALL_TIME = env["REGISTER_STALL_TIME"];
		const timeStart = performance.now();
		const serviceOptions = {
			accountability: this.accountability,
			schema: this.schema
		};
		const settings = await readPublicRegistrationOrRefuse({
			knex: this.knex,
			schema: this.schema
		}, getAuthProviders().some((authProvider) => authProvider.name === EMAIL_AUTH_PROVIDER) ? env["AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION"] : false);
		const publicRegistrationRole = settings.public_registration_role;
		const hasEmailVerification = settings.public_registration_verify_email;
		const emailFilter = settings.public_registration_email_filter;
		const first_name = input.first_name ?? null;
		const last_name = input.last_name ?? null;
		const partialUser = {
			identities: [{
				kind: EMAIL_IDENTITY_KIND,
				value: input.email,
				verified: false,
				primary: true
			}],
			password: input.password,
			role: publicRegistrationRole,
			status: hasEmailVerification ? "unverified" : "active",
			first_name,
			last_name
		};
		const filteredInput = {
			email: input.email,
			email_verified: hasEmailVerification
		};
		if (emailFilter && validatePayload(emailFilter, filteredInput).length !== 0) {
			await stall(STALL_TIME, timeStart);
			throw new ForbiddenError({ reason: "Invalid payload" });
		}
		const user = await this.getUserByEmail(input.email);
		if (isEmpty(user)) await this.createOne(partialUser);
		else if (user.status !== "unverified") {
			await stall(STALL_TIME, timeStart);
			throw new RecordNotUniqueError({
				collection: IDENTITIES_COLLECTION,
				field: "value",
				value: null
			});
		}
		if (hasEmailVerification) {
			const mailService = new MailService(serviceOptions);
			const payload = {
				email: input.email,
				scope: "pending-registration"
			};
			const token = jwt.sign(payload, env["SECRET"], {
				expiresIn: env["EMAIL_VERIFICATION_TOKEN_TTL"],
				issuer: "directus"
			});
			const verificationUrl = (input.verification_url ? new Url(input.verification_url) : new Url(env["PUBLIC_URL"]).addPath("users", "register", "verify-email")).setQuery("token", token).toString();
			mailService.send({
				to: input.email,
				subject: "Verify your email address",
				template: {
					name: "user-registration",
					data: {
						url: verificationUrl,
						email: input.email,
						first_name,
						last_name
					}
				}
			}).catch((error) => {
				logger.error(error, "Could not send email verification mail");
			});
		}
		await stall(STALL_TIME, timeStart);
	}
	async verifyRegistration(token) {
		const { email, scope } = verifyJWT(token, env["SECRET"]);
		if (scope !== "pending-registration") throw new ForbiddenError({ reason: "Not a pending registration token" });
		const user = await this.getUserByEmail(email);
		if (user?.status !== "unverified") throw new InvalidPayloadError({ reason: "Invalid verification code" });
		await transaction(this.knex, async (trx) => {
			await new UsersService({
				knex: trx,
				schema: this.schema,
				accountability: this.accountability
			}).updateOne(user.id, { status: "active" });
			await systemIdentitiesService({
				knex: trx,
				schema: this.schema
			}).updateOne(user.emailIdentityId, { verified: true });
		});
		return user.id;
	}
	async requestPasswordReset(email, url, subject) {
		const STALL_TIME = 500;
		const timeStart = performance.now();
		if (url && isUrlAllowed(url, env["PASSWORD_RESET_URL_ALLOW_LIST"]) === false) throw new InvalidPayloadError({ reason: `URL "${url}" can't be used to reset passwords` });
		const mailService = new MailService({
			schema: this.schema,
			knex: this.knex,
			accountability: this.accountability
		});
		const user = await this.getUserByEmail(email);
		if (user?.status !== "active") {
			await stall(STALL_TIME, timeStart);
			throw new ForbiddenError({ reason: "Inactive user" });
		}
		const payload = {
			email: user.email,
			scope: "password-reset",
			hash: getSimpleHash("" + user.password)
		};
		const token = jwt.sign(payload, getSecret(), {
			expiresIn: "1d",
			issuer: "directus"
		});
		const acceptUrl = (url ? new Url(url) : new Url(env["PUBLIC_URL"]).addPath("admin", "reset-password")).setQuery("token", token).toString();
		const subjectLine = subject ? subject : "Password Reset Request";
		mailService.send({
			to: user.email,
			subject: subjectLine,
			template: {
				name: "password-reset",
				data: {
					url: acceptUrl,
					email: user.email
				}
			}
		}).catch((error) => {
			logger.error(error, `Could not send password reset mail`);
		});
		await stall(STALL_TIME, timeStart);
	}
	async resetPassword(token, password) {
		const { email, scope, hash } = verifyJWT(token, getSecret());
		if (scope !== "password-reset" || !hash) throw new ForbiddenError({ reason: "Not a password reset token" });
		const opts = {};
		try {
			await this.checkPasswordPolicy([password]);
		} catch (err) {
			opts.preMutationError = err;
		}
		const user = await this.getUserByEmail(email);
		if (user?.status !== "active") throw new ForbiddenError({ reason: "Inactive user" });
		if (hash !== getSimpleHash("" + user.password)) throw new ForbiddenError({ reason: "Bad user credentials" });
		await transaction(this.knex, async (trx) => {
			await new UsersService({
				knex: trx,
				schema: this.schema,
				accountability: {
					...this.accountability ?? createDefaultAccountability(),
					admin: true
				}
			}).updateOne(user.id, {
				password,
				status: "active"
			}, opts);
			await systemIdentitiesService({
				knex: trx,
				schema: this.schema
			}).updateOne(user.emailIdentityId, { verified: true });
		});
	}
	async clearCaches(opts) {
		await clearCachesAfterCommit(this.knex, this.cache, opts);
	}
};
/**
* Point 32 B, see isPublicRegistrationOpen.
*
* @throws ForbiddenError when registration is closed for that provider
*/
async function readPublicRegistrationOrRefuse(context, providerFlag) {
	const settings = await new SettingsService({
		knex: context.knex,
		schema: context.schema
	}).readSingleton({ fields: [
		"public_registration",
		"public_registration_verify_email",
		"public_registration_role",
		"public_registration_email_filter"
	] });
	if (!isPublicRegistrationOpen(settings?.["public_registration"], providerFlag)) throw new ForbiddenError({ reason: "Public registration is disabled" });
	return {
		public_registration_role: settings["public_registration_role"] ?? null,
		public_registration_verify_email: Boolean(settings["public_registration_verify_email"]),
		public_registration_email_filter: settings["public_registration_email_filter"] ?? null
	};
}

//#endregion
export { UsersService, readPublicRegistrationOrRefuse };