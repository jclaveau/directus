import { EMAIL_AUTH_PROVIDER } from "../constants.js";
import { chunk, isEmpty } from "../utils/lodash-es-used.js";
import { useLogger } from "../logger/index.js";
import { Url } from "../utils/url.js";
import { isUrlAllowedOrUserPage, toUserPageUrl } from "../utils/user-page-url.js";
import { PRIMARY_IDENTITY_FIELDS } from "../utils/primary-identity-fields.js";
import { EMAILS_COLLECTION, fetchEmailByAddress } from "../auth/utils/user-emails.js";
import { transaction } from "../utils/transaction.js";
import database_default from "../database/index.js";
import emitter_default from "../emitter.js";
import { IDENTITIES_COLLECTION } from "../auth/utils/user-identities.js";
import { clearCachesAfterCommit } from "../utils/clear-caches-after-commit.js";
import { processPayload } from "../permissions/modules/process-payload/process-payload.js";
import { transactionHoldingActions } from "../utils/transaction-holding-actions.js";
import { ItemsService } from "./items.js";
import { getSecret } from "../utils/get-secret.js";
import { stall } from "../utils/stall.js";
import { SettingsService } from "./settings.js";
import { refuseStaleReauthentication } from "../auth/utils/reauthentication.js";
import { recordAuthEvents } from "./auth-events.js";
import { EMAIL_WRITE_FLOWS_REASON, UNFLAGGED_ACCOUNT_REASON, refuseDoublyFlaggedPrimary, refuseNonBooleanPrimary, refusePrimaryUnflag, refuseUnpatchableEmailKeys, systemEmailsService } from "./user-emails.js";
import { getAuthProviders, isPublicRegistrationOpen } from "../utils/get-auth-providers.js";
import { MailService } from "./mail/index.js";
import { validateRemainingAdminUsers } from "../permissions/modules/validate-remaining-admin/validate-remaining-admin-users.js";
import { createDefaultAccountability } from "../permissions/utils/create-default-accountability.js";
import { verifyJWT } from "../utils/jwt.js";
import { spendAddressMail } from "../auth/utils/address-mail-limiter.js";
import { describeProviders, listPasswordProviderNames } from "../auth/utils/provider-labels.js";
import { AddressOnOtherAccountError } from "../auth/utils/address-errors.js";
import { listAccountProviders, signAddressProof, signAddressVerification } from "../auth/utils/address-tokens.js";
import { refuseUnmailableDomain } from "../auth/utils/mail-domain.js";
import { pickMailLanguage, pickSavedMailLanguage, readTemplateLanguage } from "./mail/language.js";
import { IDENTITY_WRITE_FLOWS_REASON, refuseIdentityWrite } from "./user-identities.js";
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
/** The keys `directus_users` held before identities: written as identities now */
const IDENTITY_PAYLOAD_KEYS = [
	"email",
	"provider",
	"external_identifier",
	"auth_data"
];
/** Point 28 A: the keys a users payload may send for a row it creates */
const NESTED_ALIASES = {
	emails: {
		collection: EMAILS_COLLECTION,
		rowName: "address",
		creatableKeys: [
			"address",
			"primary",
			"verified",
			"date_verified",
			"user_verified"
		],
		uncreatableReason: "A new address takes \"address\", \"primary\", \"verified\", \"date_verified\" and \"user_verified\" only",
		writeFlowsReason: EMAIL_WRITE_FLOWS_REASON
	},
	identities: {
		collection: IDENTITIES_COLLECTION,
		rowName: "identity",
		creatableKeys: ["kind", "value"],
		uncreatableReason: "A new identity takes \"kind\" and \"value\" only",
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
		const updatedRows = nestedRows.filter((nestedRow) => "id" in nestedRow);
		const keptIds = nestedPayload.filter((nestedRow) => {
			return typeof nestedRow === "string" || typeof nestedRow === "number";
		});
		return {
			created: nestedRows.filter((nestedRow) => !("id" in nestedRow)),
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
* 157 A checked: a write that sets or clears the password, or adds or removes
* an address or an identity. An array of rows replaces the set, so it may
* remove one; an `update` alone only flags the primary address.
*/
function isCredentialWrite(data) {
	return data["password"] !== void 0 || NESTED_ALIAS_NAMES.some((nestedAlias) => {
		const nestedPayload = data[nestedAlias];
		if (nestedPayload === null || typeof nestedPayload !== "object") return false;
		return Array.isArray(nestedPayload) || toArray(nestedPayload["create"] ?? []).length > 0 || toArray(nestedPayload["delete"] ?? []).length > 0;
	});
}
/**
* Point 28 A: a nested create takes the keys a new row starts with; an `id`
* would turn it into an update moving that row to the new user.
*/
function refuseUncreatableKeys(nestedAlias, createdRows) {
	const { creatableKeys, uncreatableReason } = NESTED_ALIASES[nestedAlias];
	if (createdRows.some((createdRow) => {
		return Object.keys(createdRow).some((rowKey) => {
			return !creatableKeys.includes(rowKey);
		});
	})) throw new InvalidPayloadError({ reason: uncreatableReason });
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
			emailId: addressRow.id,
			emailVerified: addressRow.verified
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
		const computedField = PRIMARY_IDENTITY_FIELDS.find((fieldName) => fieldName in data);
		if (computedField !== void 0) throw new InvalidPayloadError({ reason: `${JSON.stringify(computedField)} of ${JSON.stringify(this.collection)} is computed from the addresses and the identities: write those instead` });
	}
	/**
	* Point 28 A: a row a users payload names by id is linked to that user, so
	* a row of another account would move to it. 101 A: the account's primary
	* address stays flagged.
	*
	* @throws ForbiddenError naming the first row the users don't hold
	* @throws InvalidPayloadError naming the primary address the payload unflags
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
		if (nestedAlias === "emails") refusePrimaryUnflag(namedRows, nestedRows.updated);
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
		return (url ? new Url(url) : toUserPageUrl("USER_ACCEPT_INVITE_URL", ["admin", "accept-invite"])).setQuery("token", token).toString();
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
				for (const nestedAlias of NESTED_ALIAS_NAMES) {
					const nestedRows = toNestedRows(payload, nestedAlias);
					if (nestedRows.namedIds.length > 0) throw new InvalidPayloadError({ reason: NESTED_ALIASES[nestedAlias].uncreatableReason });
					this.refuseNonAdminRowCreate(nestedAlias, nestedRows.created);
					if (this.accountability !== null) refuseUncreatableKeys(nestedAlias, nestedRows.created);
				}
				const createdEmails = toNestedRows(payload, "emails").created;
				const createdIdentities = toNestedRows(payload, "identities").created;
				refuseNonBooleanPrimary(createdEmails);
				if (createdEmails.length === 0 && createdIdentities.length === 0) throw new InvalidPayloadError({ reason: "A user needs an address or an identity" });
				refuseDoublyFlaggedPrimary(createdEmails);
				if (createdEmails.length === 1) createdEmails[0]["primary"] = true;
				else if (createdEmails.length > 1 && !createdEmails.some((createdEmail) => createdEmail["primary"])) throw new InvalidPayloadError({ reason: UNFLAGGED_ACCOUNT_REASON });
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
			const nestedEmails = toNestedRows(data, "emails");
			refuseUnpatchableEmailKeys(nestedEmails.updated);
			refuseIdentityWrite(toNestedRows(data, "identities").updated);
			refuseDoublyFlaggedPrimary([...nestedEmails.created, ...nestedEmails.updated]);
			for (const nestedAlias of NESTED_ALIAS_NAMES) {
				const nestedRows = toNestedRows(data, nestedAlias);
				this.refuseNonAdminRowCreate(nestedAlias, nestedRows.created);
				if (this.accountability !== null) refuseUncreatableKeys(nestedAlias, nestedRows.created);
				await this.refuseForeignNestedRows(keys, nestedAlias, nestedRows);
			}
			if (keys.length > 1 && nestedEmails.created.length > 0) throw new RecordNotUniqueError({
				collection: EMAILS_COLLECTION,
				field: "address",
				value: null
			});
			if (isCredentialWrite(data)) await refuseStaleReauthentication(this.knex, this.accountability, keys);
			if (data["password"]) await this.checkPasswordPolicy([data["password"]]);
			if (data["tfa_secret"] !== void 0) throw new InvalidPayloadError({ reason: `You can't change the "tfa_secret" value manually` });
		} catch (err) {
			opts.preMutationErrorsByKey ??= /* @__PURE__ */ new Map();
			for (const key of keys) if (!opts.preMutationErrorsByKey.has(String(key))) opts.preMutationErrorsByKey.set(String(key), err);
		}
		return await super.updateGroups(groups, opts);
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
				const mailLanguage = await readTemplateLanguage("user-invitation", pickMailLanguage(user?.language));
				const subjectLine = subject ?? {
					en: "You've been invited",
					fr: "Vous avez reçu une invitation"
				}[mailLanguage];
				mailService.send({
					to: user?.email ?? email$1,
					subject: subjectLine,
					template: {
						name: "user-invitation",
						language: mailLanguage,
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
	* status; the address is written past it, which only an invite flow may.
	*/
	async createInvitedUser(email, role, opts) {
		const addressRows = [{
			address: email,
			primary: true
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
		await transaction(this.knex, async (trx) => {
			await new UsersService({
				knex: trx,
				schema: this.schema
			}).updateOne(user.id, {
				password,
				status: "active"
			});
			await systemEmailsService({
				knex: trx,
				schema: this.schema
			}).updateOne(user.emailId, { verified: true });
		});
	}
	async registerUser(input) {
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
		try {
			await refuseUnmailableDomain(input.email);
		} catch (error) {
			await stall(STALL_TIME, timeStart);
			throw error;
		}
		const user = await this.getUserByEmail(input.email);
		let registeredUserId = user?.id;
		if (user === void 0) registeredUserId = await transaction(this.knex, async (trx) => {
			const createdId = await new UsersService({
				knex: trx,
				schema: this.schema,
				accountability: this.accountability
			}).createOne(partialUser);
			await recordAuthEvents({
				knex: trx,
				schema: this.schema
			}, [{
				event: "address_register",
				address: input.email,
				to_user: createdId
			}]);
			return createdId;
		});
		else if (user.status !== "unverified") {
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
			const mailLanguage = await readTemplateLanguage("user-registration", pickMailLanguage(user?.language));
			const token = signAddressVerification({
				user: registeredUserId,
				address: input.email,
				flow: "sign-up"
			});
			const verificationUrl = (input.verification_url ? new Url(input.verification_url) : toUserPageUrl("USER_VERIFY_EMAIL_URL", ["admin", "verify-email"])).setQuery("token", token).toString();
			mailService.send({
				to: input.email,
				subject: {
					en: "Verify your email address",
					fr: "Vérifiez votre adresse e-mail"
				}[mailLanguage],
				template: {
					name: "user-registration",
					language: mailLanguage,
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
	/**
	* 184.1 A: someone signed up with the verified address of an account. The
	* answer tells nothing, so neither does a mail left unsent.
	*/
	async mailHeldAddress(addressHolder) {
		try {
			await spendAddressMail({
				knex: this.knex,
				schema: this.schema
			}, addressHolder.email.toLowerCase());
		} catch (error) {
			logger.warn(error, "Account mail of a registered address not sent");
			return;
		}
		const accountProviders = await listAccountProviders(this.knex, addressHolder.id);
		const mailLanguage = await readTemplateLanguage("user-registration-held", pickSavedMailLanguage(addressHolder.language));
		new MailService({
			schema: this.schema,
			knex: this.knex,
			accountability: null
		}).send({
			to: addressHolder.email,
			subject: {
				en: "You already have an account",
				fr: "Vous avez déjà un compte"
			}[mailLanguage],
			template: {
				name: "user-registration-held",
				language: mailLanguage,
				data: {
					url: toUserPageUrl("USER_ACCOUNT_URL", ["admin", "login"]).toString(),
					providers: describeProviders(accountProviders, mailLanguage)
				}
			}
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
		const toResetPageUrl = (pageQuery) => {
			const resetPageUrl = url ? new Url(url) : toUserPageUrl("USER_RESET_PASSWORD_URL", ["admin", "reset-password"]);
			for (const [queryName, queryValue] of Object.entries(pageQuery)) resetPageUrl.setQuery(queryName, queryValue);
			return resetPageUrl.toString();
		};
		const mailLanguage = pickMailLanguage(user.language);
		const mailTemplate = user.emailVerified ? {
			name: "password-reset",
			language: await readTemplateLanguage("password-reset", mailLanguage),
			data: {
				url: toResetPageUrl({ token }),
				email: user.email
			}
		} : await this.describeUnverifiedReset(user, token, toResetPageUrl, mailLanguage);
		const subjectLine = subject ? subject : {
			en: "Password Reset Request",
			fr: "Demande de réinitialisation du mot de passe"
		}[mailTemplate.language];
		mailService.send({
			to: user.email,
			subject: subjectLine,
			template: mailTemplate
		}).catch((error) => {
			logger.error(error, `Could not send password reset mail`);
		});
		await stall(STALL_TIME, timeStart);
	}
	/**
	* The reset mail of an address nobody proved: the account may be someone
	* else's. 187 A: a password account is reset, or the address opens a new
	* account. 173.3 A: an account with another login is never reset before
	* that login, which verifies the address.
	*/
	async describeUnverifiedReset(user, resetToken, toResetPageUrl, mailLanguage) {
		const otherProviders = await this.listOtherProviders(user.id);
		const newAccountUrl = await this.canRegisterAddress(user.email) ? toResetPageUrl({ proof: signAddressProof({
			address: user.email,
			providers: await listAccountProviders(this.knex, user.id),
			canRegister: true
		}, "1d") }) : "";
		if (otherProviders.length === 0) return {
			name: "password-reset-unverified",
			language: await readTemplateLanguage("password-reset-unverified", mailLanguage),
			data: {
				url: toResetPageUrl({ token: resetToken }),
				email: user.email,
				newAccountUrl
			}
		};
		const verifyToken = signAddressVerification({
			user: user.id,
			address: user.email,
			flow: "sign-up"
		});
		const loginMailLanguage = await readTemplateLanguage("password-reset-login", mailLanguage);
		return {
			name: "password-reset-login",
			language: loginMailLanguage,
			data: {
				url: toResetPageUrl({
					verify: verifyToken,
					token: resetToken
				}),
				email: user.email,
				newAccountUrl,
				providers: describeProviders(otherProviders, loginMailLanguage)
			}
		};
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
		if (user?.status !== "active") throw new ForbiddenError({ reason: "Inactive user" });
		if (hash !== getSimpleHash("" + user.password)) throw new ForbiddenError({ reason: "Bad user credentials" });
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
			await systemEmailsService({
				knex: trx,
				schema: this.schema
			}).updateOne(user.emailId, { verified: true });
		});
	}
	async clearCaches(opts) {
		await clearCachesAfterCommit(this.knex, this.cache, opts);
	}
};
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
export { UsersService, readAddressRegistrationOrRefuse, readPublicRegistrationOrRefuse };