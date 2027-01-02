import { EMAIL_AUTH_PROVIDER } from "../constants.js";
import { chunk, isEmpty, isNil } from "../utils/lodash-es-used.js";
import { useLogger } from "../logger/index.js";
import { Url } from "../utils/url.js";
import { isUrlAllowedOrUserPage, toUserPageUrl } from "../utils/user-page-url.js";
import { IDENTITIES_COLLECTION, MAIL_LINK_IDENTITY_KIND } from "../auth/utils/stored-user-identities.js";
import { COMPUTED_USER_FIELDS } from "../utils/computed-user-fields.js";
import { EMAILS_COLLECTION, fetchContactEmail, fetchEmailByAddress, isAddressProven } from "../auth/utils/stored-user-emails.js";
import database_default from "../database/index.js";
import emitter_default from "../emitter.js";
import { clearCachesAfterCommit } from "../utils/clear-caches-after-commit.js";
import { USER_SECRET_FIELDS, refuseMaskedSecrets } from "../utils/masked-secrets.js";
import { processPayload } from "../permissions/modules/process-payload/process-payload.js";
import { transactionHoldingActions } from "../utils/transaction-holding-actions.js";
import { ItemsService } from "./items.js";
import { SettingsService } from "./settings.js";
import { spendAccountAttempt } from "../auth/utils/account-attempts-limiter.js";
import { getSecret } from "../utils/get-secret.js";
import { stall } from "../utils/stall.js";
import { getAuthProviders, isPublicRegistrationOpen } from "../utils/get-auth-providers.js";
import { MailService } from "./mail/index.js";
import { refuseStaleReauthentication } from "../auth/utils/reauthentication.js";
import { transactionEmittingActions } from "../utils/transaction-emitting-actions.js";
import { recordAuthEvents } from "./auth-events.js";
import { pickMailLanguage, pickSavedMailLanguage, translateTemplateMail } from "./mail/language.js";
import { describeProviders, listPasswordProviderNames } from "../auth/utils/provider-labels.js";
import { listAccountProviders, listOtherLogins } from "../auth/utils/account-logins.js";
import { AddressOnOtherAccountError } from "../auth/utils/address-errors.js";
import { verifyJWT } from "../utils/jwt.js";
import { signAddressProof, signAddressVerification } from "../auth/utils/address-tokens.js";
import { writeProvenAddress } from "./proven-addresses.js";
import { IDENTITY_WRITE_FLOWS_REASON, refuseIdentityWrite } from "./user-identities.js";
import { EMAIL_WRITE_FLOWS_REASON, UNFLAGGED_ACCOUNT_REASON, refuseContactUnflag, refuseDoublyFlaggedContact, refuseNonBooleanContact, refuseUnpatchableEmailKeys, refuseVerificationKeys, systemEmailsService } from "./user-emails.js";
import { validateRemainingAdminUsers } from "../permissions/modules/validate-remaining-admin/validate-remaining-admin-users.js";
import { createDefaultAccountability } from "../permissions/utils/create-default-accountability.js";
import { settleAccountRows } from "./settle-account-rows.js";
import { refuseUnmailableDomain } from "../auth/utils/mail-domain.js";
import { useEnv } from "@directus/env";
import { ErrorCode, ForbiddenError, InvalidPayloadError, RecordNotUniqueError, isDirectusError } from "@directus/errors";
import { UserIntegrityCheckFlag } from "@directus/types";
import { performance } from "node:perf_hooks";
import { getSimpleHash, toArray, validatePayload } from "@directus/utils";
import { FailedValidationError, joiValidationErrorItemToErrorExtensions } from "@directus/validation";
import jwt from "jsonwebtoken";

//#region src/services/users.ts
const env = useEnv();
const logger = useLogger();
const UNLINK_CHUNK_SIZE = 1e4;
/** 309 A: the mailed reset proves the inbox, as the sign-up link would */
const RESETTABLE_STATUSES = ["active", "unverified"];
/** The keys `directus_users` held before identities: written as identities now */
const IDENTITY_PAYLOAD_KEYS = [
	"email",
	"provider",
	"external_identifier",
	"auth_data"
];
const PASSWORD_RESET_SUBJECTS = {
	en: "Password Reset Request",
	fr: "Demande de réinitialisation du mot de passe"
};
const NESTED_ALIASES = {
	emails: {
		collection: EMAILS_COLLECTION,
		rowName: "address",
		writeFlowsReason: EMAIL_WRITE_FLOWS_REASON
	},
	identities: {
		collection: IDENTITIES_COLLECTION,
		rowName: "identity",
		writeFlowsReason: IDENTITY_WRITE_FLOWS_REASON
	}
};
const NESTED_ALIAS_NAMES = Object.keys(NESTED_ALIASES);
/**
* The address or identity rows a users payload writes nested, in either o2m
* shape: an array (a row with an `id` is updated) or
* `{ create, update, delete }`.
*/
function toNestedRows(data, nestedAlias) {
	const nestedPayload = data[nestedAlias];
	if (Array.isArray(nestedPayload)) {
		const nestedRows = nestedPayload.filter((nestedRow) => {
			return nestedRow !== null && typeof nestedRow === "object";
		});
		const updatedRows = nestedRows.filter(({ id }) => !isNil(id));
		const keptIds = nestedPayload.filter((nestedRow) => {
			return typeof nestedRow === "string" || typeof nestedRow === "number";
		});
		return {
			created: nestedRows.filter(({ id }) => isNil(id)),
			updated: updatedRows,
			namedIds: [...keptIds, ...updatedRows.map((nestedRow) => nestedRow.id)]
		};
	}
	if (nestedPayload !== null && typeof nestedPayload === "object") {
		const updatedRows = toArray(nestedPayload["update"] ?? []);
		return {
			created: toArray(nestedPayload["create"] ?? []),
			updated: updatedRows,
			namedIds: updatedRows.map((nestedRow) => nestedRow["id"])
		};
	}
	return {
		created: [],
		updated: [],
		namedIds: []
	};
}
/**
* 157 A checked: a write that sets or clears the password or the static token
* (314 A), or adds or removes an address or an identity. An array of rows
* replaces the set, so it may remove one; an `update` alone only flags the
* contact address.
*/
function isCredentialWrite(data) {
	return data["password"] !== void 0 || data["token"] !== void 0 || NESTED_ALIAS_NAMES.some((nestedAlias) => {
		const nestedPayload = data[nestedAlias];
		if (nestedPayload === null || typeof nestedPayload !== "object") return false;
		return Array.isArray(nestedPayload) || toArray(nestedPayload["create"] ?? []).length > 0 || toArray(nestedPayload["delete"] ?? []).length > 0;
	});
}
/**
* 247 C: a nested create takes the columns of its row, the account aside, which
* holds it.
*/
function refuseUncreatableKeys(schema, nestedAlias, createdRows) {
	if (nestedAlias === "emails") refuseVerificationKeys(createdRows);
	const { collection, rowName } = NESTED_ALIASES[nestedAlias];
	const { fields } = schema.collections[collection];
	const refusedKey = createdRows.flatMap(Object.keys).find((rowKey) => {
		return rowKey === "user" || (fields[rowKey]?.alias ?? true);
	});
	if (refusedKey !== void 0) throw new InvalidPayloadError({ reason: `A new ${rowName} takes no ${JSON.stringify(refusedKey)}` });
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
		const addressRow = await fetchEmailByAddress(this.knex, email);
		if (!addressRow) return;
		const user = await this.knex.select("id", "role", "status", "password", "language").from("directus_users").where("id", addressRow.user).first();
		return user && {
			...user,
			email: addressRow.address,
			emailVerified: await isAddressProven(this.knex, addressRow.id),
			emailContact: Boolean(addressRow.contact)
		};
	}
	/**
	* The keys `directus_users` held before identities are refused, never
	* silently dropped: the address or the identity is written itself, nested or
	* by its own endpoints.
	*
	* @throws InvalidPayloadError
	*/
	refuseIdentityKeys(data) {
		const identityKey = IDENTITY_PAYLOAD_KEYS.find((payloadKey) => payloadKey in data);
		if (identityKey !== void 0) {
			const writtenKey = identityKey === "email" ? "emails" : "identities";
			throw new InvalidPayloadError({ reason: `Users have no ${JSON.stringify(identityKey)} field: write ${JSON.stringify(writtenKey)} instead` });
		}
		const computedField = COMPUTED_USER_FIELDS.find((fieldName) => fieldName in data);
		if (computedField !== void 0) throw new InvalidPayloadError({ reason: `${JSON.stringify(computedField)} of ${JSON.stringify(this.collection)} is computed from the addresses and the identities: write those instead` });
	}
	/**
	* Point 28 A: a row a users payload names by id is linked to that user, so
	* a row of another account would move to it. 101 A: the account's contact
	* address stays flagged.
	*
	* @throws ForbiddenError naming the first row the users don't hold
	* @throws InvalidPayloadError naming the contact address the payload unflags
	*/
	async refuseForeignNestedRows(keys, nestedAlias, nestedRows) {
		if (nestedRows.namedIds.length === 0) return;
		const { collection, rowName } = NESTED_ALIASES[nestedAlias];
		const namedRows = await this.knex.select("*").from(collection).whereIn("id", nestedRows.namedIds);
		const ownedIds = keys.length === 1 ? namedRows.filter((namedRow) => {
			return namedRow.user.toLowerCase() === String(keys[0]).toLowerCase();
		}).map((namedRow) => namedRow.id.toLowerCase()) : [];
		const foreignId = nestedRows.namedIds.find((namedId) => {
			return !ownedIds.includes(String(namedId).toLowerCase());
		});
		if (foreignId !== void 0) throw new ForbiddenError({ reason: `The ${rowName} ${JSON.stringify(foreignId)} isn't one of the account's` });
		const flagsAnother = [...nestedRows.created, ...nestedRows.updated].some((nestedRow) => nestedRow["contact"] === true);
		if (nestedAlias === "emails" && !flagsAnother) refuseContactUnflag(namedRows, nestedRows.updated);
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
		return (url ? new Url(url) : toUserPageUrl("USER_ACCEPT_INVITE_URL")).setQuery("token", token).toString();
	}
	/**
	* Create multiple new users
	*/
	async createMany(data, opts = {}) {
		const passwords = data.filter((payload) => "password" in payload && payload["password"] !== null).map((payload) => payload["password"]);
		const someActive = data.some((payload) => !("status" in payload) || payload["status"] === "active");
		const settledRows = [...data];
		try {
			for (const [payloadIndex, sentPayload] of data.entries()) {
				refuseMaskedSecrets([sentPayload], USER_SECRET_FIELDS);
				const payload = this.accountability?.admin === true ? await settleAccountRows(this, sentPayload, {
					key: sentPayload["id"] ?? void 0,
					isNew: true
				}) : sentPayload;
				settledRows[payloadIndex] = payload;
				this.refuseIdentityKeys(payload);
				for (const nestedAlias of NESTED_ALIAS_NAMES) {
					const { rowName } = NESTED_ALIASES[nestedAlias];
					const nestedRows = toNestedRows(payload, nestedAlias);
					if (nestedRows.namedIds.length > 0) throw new InvalidPayloadError({ reason: `A new account can't name the ${rowName} ${JSON.stringify(nestedRows.namedIds[0])} by its id` });
					this.refuseNonAdminRowCreate(nestedAlias, nestedRows.created);
					if (this.accountability !== null) refuseUncreatableKeys(this.schema, nestedAlias, nestedRows.created);
				}
				const createdEmails = toNestedRows(payload, "emails").created;
				const createdIdentities = toNestedRows(payload, "identities").created;
				refuseNonBooleanContact(createdEmails);
				if (createdEmails.length === 0 && createdIdentities.length === 0) throw new InvalidPayloadError({ reason: "A user needs an address or an identity" });
				refuseDoublyFlaggedContact(createdEmails);
				if (createdEmails.length === 1) createdEmails[0]["contact"] = true;
				else if (createdEmails.length > 1 && !createdEmails.some((createdEmail) => createdEmail["contact"])) throw new InvalidPayloadError({ reason: UNFLAGGED_ACCOUNT_REASON });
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
		}).createMany(settledRows, opts);
	}
	/**
	* Update users in groups, each group one change applied to the keys it names.
	* Every update entrypoint funnels through here.
	*/
	async updateGroups(groups, opts = {}) {
		const settledGroups = [...groups];
		for (const [groupIndex, { data: sentData, keys }] of groups.entries()) try {
			refuseMaskedSecrets([sentData], USER_SECRET_FIELDS);
			const changedData = this.accountability?.admin === true && keys.length === 1 ? await settleAccountRows(this, sentData, {
				key: keys[0],
				isNew: false
			}) : sentData;
			settledGroups[groupIndex] = {
				keys,
				data: changedData
			};
			this.refuseIdentityKeys(changedData);
			const nestedEmails = toNestedRows(changedData, "emails");
			refuseUnpatchableEmailKeys(nestedEmails.updated);
			refuseIdentityWrite(toNestedRows(changedData, "identities").updated);
			refuseDoublyFlaggedContact([...nestedEmails.created, ...nestedEmails.updated]);
			for (const nestedAlias of NESTED_ALIAS_NAMES) {
				const nestedRows = toNestedRows(changedData, nestedAlias);
				this.refuseNonAdminRowCreate(nestedAlias, nestedRows.created);
				if (this.accountability !== null) refuseUncreatableKeys(this.schema, nestedAlias, nestedRows.created);
				await this.refuseForeignNestedRows(keys, nestedAlias, nestedRows);
			}
			if (keys.length > 1 && nestedEmails.created.length > 0) throw new RecordNotUniqueError({
				collection: EMAILS_COLLECTION,
				field: "address",
				value: null
			});
			if (isCredentialWrite(changedData)) await refuseStaleReauthentication(this.knex, this.accountability, keys);
			if (changedData["password"]) await this.checkPasswordPolicy([changedData["password"]]);
			if (changedData["tfa_secret"] !== void 0) throw new InvalidPayloadError({ reason: `You can't change the "tfa_secret" value manually` });
		} catch (err) {
			opts.preMutationErrorsByKey ??= /* @__PURE__ */ new Map();
			for (const key of keys) if (!opts.preMutationErrorsByKey.has(String(key))) opts.preMutationErrorsByKey.set(String(key), err);
		}
		return await super.updateGroups(settledGroups, opts);
	}
	/** 88 A': a non-admin's rows come from the register, login, invite */
	refuseNonAdminRowCreate(nestedAlias, createdRows) {
		if (this.accountability !== null && this.accountability.admin !== true && createdRows.length > 0) throw new InvalidPayloadError({ reason: NESTED_ALIASES[nestedAlias].writeFlowsReason });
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
			if (url && isUrlAllowedOrUserPage(url, env["USER_INVITE_URL_ALLOW_LIST"], "USER_ACCEPT_INVITE_URL") === false) throw new InvalidPayloadError({ reason: `URL "${url}" can't be used to invite users` });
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
				const invitationMail = await translateTemplateMail({
					templateName: "user-invitation",
					language: pickMailLanguage(user?.language),
					subjects: {
						en: "You've been invited",
						fr: "Vous avez reçu une invitation"
					},
					data: {
						url: this.inviteUrl(user?.email ?? email$1, url),
						email: user?.email ?? email$1
					}
				});
				mailService.send({
					to: user?.email ?? email$1,
					...invitationMail,
					...subject ? { subject } : {}
				}).catch((error) => {
					logger.error(error, `Could not send user invitation mail`);
				});
			}
		}
	}
	/**
	* 88 A': a non-admin inviter's users create permission checks the role and
	* status; the address is written past it, which only an invite flow may.
	*/
	async createInvitedUser(email, role, opts) {
		const addressRows = [{
			address: email,
			contact: true
		}];
		if (this.accountability === null || this.accountability.admin === true) {
			await this.createOne({
				emails: addressRows,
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
			emails: addressRows
		}, opts);
	}
	async acceptInvite(token, password) {
		const { email, scope } = verifyJWT(token, getSecret());
		if (scope !== "invite") throw new ForbiddenError({ reason: "Not an invite token" });
		const user = await this.getUserByEmail(email);
		if (user?.status !== "invited") throw new InvalidPayloadError({ reason: `Email address ${email} hasn't been invited` });
		await transactionEmittingActions(this.knex, async (trx, bypassEmitAction) => {
			await new UsersService({
				knex: trx,
				schema: this.schema
			}).updateOne(user.id, {
				password,
				status: "active"
			}, { bypassEmitAction });
			await writeProvenAddress({
				knex: trx,
				schema: this.schema,
				requester: {
					user: user.id,
					ip: this.accountability?.ip ?? null
				},
				bypassEmitAction
			}, user.id, user.email, MAIL_LINK_IDENTITY_KIND);
		});
	}
	async registerUser(input, requesterIp = null) {
		if (input.verification_url && isUrlAllowedOrUserPage(input.verification_url, env["USER_REGISTER_URL_ALLOW_LIST"], "USER_VERIFY_EMAIL_URL") === false) throw new InvalidPayloadError({ reason: `URL "${input.verification_url}" can't be used to verify registered users` });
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
			emails: [{
				address: input.email,
				contact: true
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
		try {
			await this.checkPasswordPolicy([input.password]);
			await refuseUnmailableDomain(input.email);
		} catch (error) {
			await stall(STALL_TIME, timeStart);
			throw error;
		}
		const user = await this.getUserByEmail(input.email);
		let registeredUserId = user?.id;
		if (user === void 0) {
			const createUser = async (trx, bypassEmitAction) => {
				const createdId = await new UsersService({
					knex: trx,
					schema: this.schema,
					accountability: this.accountability
				}).createOne(partialUser, { bypassEmitAction });
				await recordAuthEvents({
					knex: trx,
					schema: this.schema,
					requester: {
						user: createdId,
						ip: requesterIp
					},
					bypassEmitAction
				}, [{
					event: "address_register",
					address: input.email,
					to_user: createdId
				}]);
				return createdId;
			};
			registeredUserId = await transactionEmittingActions(this.knex, createUser);
		} else if (user.status !== "unverified") {
			if (hasEmailVerification && user.emailVerified) {
				await this.mailHeldAddress(user);
				await stall(STALL_TIME, timeStart);
				return;
			}
			await stall(STALL_TIME, timeStart);
			throw new RecordNotUniqueError({
				collection: EMAILS_COLLECTION,
				field: "address",
				value: null
			});
		}
		if (hasEmailVerification) {
			const mailService = new MailService(serviceOptions);
			const token = signAddressVerification({
				user: registeredUserId,
				address: input.email,
				flow: "sign-up"
			});
			const verificationUrl = (input.verification_url ? new Url(input.verification_url) : toUserPageUrl("USER_VERIFY_EMAIL_URL")).setQuery("token", token).toString();
			const registrationMail = await translateTemplateMail({
				templateName: "user-registration",
				language: pickMailLanguage(user?.language),
				subjects: {
					en: "Verify your email address",
					fr: "Vérifiez votre adresse e-mail"
				},
				data: {
					url: verificationUrl,
					email: input.email,
					first_name,
					last_name
				}
			});
			mailService.send({
				to: input.email,
				...registrationMail
			}).catch((error) => {
				logger.error(error, "Could not send email verification mail");
			});
		}
		await stall(STALL_TIME, timeStart);
	}
	/**
	* 184.1 A: someone signed up with the verified address of an account. The
	* answer tells nothing, so neither does a mail left unsent.
	*/
	async mailHeldAddress(addressHolder) {
		try {
			await spendAccountAttempt({
				knex: this.knex,
				schema: this.schema
			}, "address-mail", addressHolder.email.toLowerCase());
		} catch (error) {
			logger.warn(error, "Account mail of a registered address not sent");
			return;
		}
		const accountProviders = await listAccountProviders(this.knex, addressHolder.id);
		const mailedPageUrl = accountProviders.length > 0 ? toUserPageUrl("USER_LOGIN_URL") : toUserPageUrl("USER_RESET_PASSWORD_URL");
		const heldAddressMail = await translateTemplateMail({
			templateName: "user-registration-held",
			language: pickSavedMailLanguage(addressHolder.language),
			subjects: {
				en: "You already have an account",
				fr: "Vous avez déjà un compte"
			},
			data: (templateLanguage) => {
				return {
					url: mailedPageUrl.toString(),
					providers: describeProviders(accountProviders, templateLanguage)
				};
			}
		});
		new MailService({
			schema: this.schema,
			knex: this.knex,
			accountability: null
		}).send({
			to: addressHolder.email,
			...heldAddressMail
		}).catch((error) => {
			logger.error(error, "Could not send the account mail");
		});
	}
	async requestPasswordReset(email, url, subject) {
		const STALL_TIME = 500;
		const timeStart = performance.now();
		if (url && isUrlAllowedOrUserPage(url, env["PASSWORD_RESET_URL_ALLOW_LIST"], "USER_RESET_PASSWORD_URL") === false) throw new InvalidPayloadError({ reason: `URL "${url}" can't be used to reset passwords` });
		const mailService = new MailService({
			schema: this.schema,
			knex: this.knex,
			accountability: this.accountability
		});
		const typedUser = await this.getUserByEmail(email);
		if (!typedUser || !RESETTABLE_STATUSES.includes(typedUser.status)) {
			await stall(STALL_TIME, timeStart);
			throw new ForbiddenError({ reason: "Inactive user" });
		}
		try {
			await spendAccountAttempt({
				knex: this.knex,
				schema: this.schema
			}, "password-reset", typedUser.id);
		} catch (error) {
			await stall(STALL_TIME, timeStart);
			throw error;
		}
		const toResetPageUrl = (pageQuery) => {
			const resetPageUrl = url ? new Url(url) : toUserPageUrl("USER_RESET_PASSWORD_URL");
			for (const [queryName, queryValue] of Object.entries(pageQuery)) resetPageUrl.setQuery(queryName, queryValue);
			return resetPageUrl.toString();
		};
		const mailLanguage = pickMailLanguage(typedUser.language);
		if (!typedUser.emailContact && !typedUser.emailVerified) await this.mailNewAccount(mailService, typedUser, toResetPageUrl, mailLanguage);
		const user = typedUser.emailContact ? typedUser : await this.withContactEmail(typedUser);
		if (!user) {
			await stall(STALL_TIME, timeStart);
			throw new ForbiddenError({ reason: "The account has no contact address" });
		}
		const payload = {
			email: user.email,
			scope: "password-reset",
			hash: getSimpleHash("" + user.password)
		};
		const otherLogins = user.emailVerified ? await listOtherLogins(this.knex, user.id) : [];
		const token = jwt.sign({
			...payload,
			...otherLogins.length > 0 && { otherLogins }
		}, getSecret(), {
			expiresIn: "1d",
			issuer: "directus"
		});
		const resetMail = user.emailVerified ? await translateTemplateMail({
			templateName: "password-reset",
			language: mailLanguage,
			subjects: PASSWORD_RESET_SUBJECTS,
			data: {
				url: toResetPageUrl({ token }),
				email: user.email
			}
		}) : await this.describeUnverifiedReset(user, token, toResetPageUrl, mailLanguage);
		mailService.send({
			to: user.email,
			...resetMail,
			...subject ? { subject } : {}
		}).catch((error) => {
			logger.error(error, `Could not send password reset mail`);
		});
		await stall(STALL_TIME, timeStart);
	}
	/** The account, read by its contact address instead of the typed one */
	async withContactEmail(account) {
		const contactRow = await fetchContactEmail(this.knex, account.id);
		return contactRow && {
			...account,
			email: contactRow.address,
			emailVerified: await isAddressProven(this.knex, contactRow.id)
		};
	}
	/**
	* 310 A: the reset of a secondary address nobody proved goes to the contact
	* one, so whoever typed theirs gets the new account of 187 A alone.
	*/
	async mailNewAccount(mailService, addressHolder, toResetPageUrl, mailLanguage) {
		const newAccountUrl = await this.signNewAccountUrl(addressHolder, toResetPageUrl);
		if (newAccountUrl === "") return;
		const newAccountMail = await translateTemplateMail({
			templateName: "password-reset-new-account",
			language: mailLanguage,
			subjects: {
				en: "Open a new account",
				fr: "Ouvrir un nouveau compte"
			},
			data: {
				url: newAccountUrl,
				email: addressHolder.email
			}
		});
		mailService.send({
			to: addressHolder.email,
			...newAccountMail
		}).catch((error) => {
			logger.error(error, "Could not send new account mail");
		});
	}
	/**
	* The page opening a new account with the address, empty when public
	* registration would refuse it.
	*/
	async signNewAccountUrl(addressHolder, toResetPageUrl) {
		if (!await this.canRegisterAddress(addressHolder.email)) return "";
		return toResetPageUrl({ proof: signAddressProof({
			address: addressHolder.email,
			providers: await listAccountProviders(this.knex, addressHolder.id),
			canRegister: true
		}, "1d") });
	}
	/**
	* The reset mail of an address nobody proved: the account may be someone
	* else's. 187 A: a password account is reset, or the address opens a new
	* account. 173.3 A: an account with another login is never reset before
	* that login, which verifies the address.
	*/
	async describeUnverifiedReset(user, resetToken, toResetPageUrl, mailLanguage) {
		const otherProviders = await this.listOtherProviders(user.id);
		const newAccountUrl = await this.signNewAccountUrl(user, toResetPageUrl);
		if (otherProviders.length === 0) return translateTemplateMail({
			templateName: "password-reset-unverified",
			language: mailLanguage,
			subjects: PASSWORD_RESET_SUBJECTS,
			data: {
				url: toResetPageUrl({ token: resetToken }),
				email: user.email,
				newAccountUrl
			}
		});
		const verifyToken = signAddressVerification({
			user: user.id,
			address: user.email,
			flow: "sign-up"
		});
		return translateTemplateMail({
			templateName: "password-reset-login",
			language: mailLanguage,
			subjects: PASSWORD_RESET_SUBJECTS,
			data: (templateLanguage) => {
				return {
					url: toResetPageUrl({
						verify: verifyToken,
						token: resetToken
					}),
					email: user.email,
					newAccountUrl,
					providers: describeProviders(otherProviders, templateLanguage)
				};
			}
		});
	}
	/** Whether the proven address could sign up with a password */
	async canRegisterAddress(address) {
		try {
			await readAddressRegistrationOrRefuse({
				knex: this.knex,
				schema: this.schema
			}, address, env["AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION"]);
			return true;
		} catch (error) {
			if (isDirectusError(error, ErrorCode.Forbidden)) return false;
			throw error;
		}
	}
	/** The providers the account logs in with, the password one aside */
	async listOtherProviders(userId) {
		const passwordProviders = listPasswordProviderNames();
		return (await listAccountProviders(this.knex, userId)).filter((providerName) => !passwordProviders.includes(providerName));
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
		if (!user || !RESETTABLE_STATUSES.includes(user.status)) throw new ForbiddenError({ reason: "Inactive user" });
		if (!user.emailContact || hash !== getSimpleHash(`${user.password}`)) throw new ForbiddenError({ reason: "Bad user credentials" });
		const otherProviders = user.emailVerified ? [] : await this.listOtherProviders(user.id);
		if (otherProviders.length > 0) {
			const canRegister = await this.canRegisterAddress(user.email);
			throw new AddressOnOtherAccountError({
				address: user.email,
				providers: otherProviders,
				canRegister,
				resetRefused: true,
				proof: signAddressProof({
					address: user.email,
					providers: otherProviders,
					canRegister
				}, "1d")
			});
		}
		await transactionEmittingActions(this.knex, async (trx, bypassEmitAction) => {
			const service = new UsersService({
				knex: trx,
				schema: this.schema,
				accountability: {
					...this.accountability ?? createDefaultAccountability(),
					admin: true
				}
			});
			if (!user.emailVerified) delete service.accountability?.session;
			await service.updateOne(user.id, {
				password,
				status: "active"
			}, {
				...opts,
				bypassEmitAction
			});
			const addressContext = {
				knex: trx,
				schema: this.schema,
				requester: {
					user: user.id,
					ip: this.accountability?.ip ?? null
				},
				bypassEmitAction
			};
			if (!user.emailVerified) await removeSquattedAccess(addressContext, service.accountability, user);
			await writeProvenAddress(addressContext, user.id, user.email, MAIL_LINK_IDENTITY_KIND);
		});
	}
	async clearCaches(opts) {
		await clearCachesAfterCommit(this.knex, this.cache, opts);
	}
};
/**
* 325 A: whoever opened an account nobody proved may hold other ways in. The
* first proof of its contact address removes them: the static token, the other
* addresses and, with them, their identities (301 A). The TFA secret stays
* (328 A): the owner of a migrated account set it, and the inbox alone would
* get past it.
*/
async function removeSquattedAccess(context, accountability, user) {
	const { knex, schema, bypassEmitAction } = context;
	await new ItemsService("directus_users", {
		knex,
		schema,
		accountability
	}).updateOne(user.id, { token: null }, { bypassEmitAction });
	await systemEmailsService(context).deleteByQuery({
		filter: {
			user: { _eq: user.id },
			address: { _neq: user.email }
		},
		limit: -1
	}, {
		bypassLimits: true,
		bypassEmitAction
	});
}
/** `public_registration_verify_email`: the account waited for its link */
async function activateRegisteredUser(trxContext, userId) {
	if (await trxContext.knex.select("id").from("directus_users").where({
		id: userId,
		status: "unverified"
	}).first() !== void 0) await new UsersService(trxContext).updateOne(userId, { status: "active" }, { bypassEmitAction: trxContext.bypassEmitAction });
}
/**
* The registration of a proven address, under the provider's flag.
*
* @throws ForbiddenError when registration is closed for that provider, or
* the address fails `public_registration_email_filter`
*/
async function readAddressRegistrationOrRefuse(context, address, providerFlag) {
	const settings = await readPublicRegistrationOrRefuse(context, providerFlag);
	const emailFilter = settings.public_registration_email_filter;
	if (emailFilter && validatePayload(emailFilter, {
		email: address,
		email_verified: true
	}).length !== 0) throw new ForbiddenError({ reason: "Invalid payload" });
	return settings;
}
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
export { UsersService, activateRegisteredUser, readAddressRegistrationOrRefuse, readPublicRegistrationOrRefuse, removeSquattedAccess };