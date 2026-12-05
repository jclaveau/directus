import { useLogger } from "../logger/index.js";
import { EMAIL_IDENTITY_KIND, IDENTITIES_COLLECTION } from "../auth/utils/user-identities.js";
import { transaction } from "../utils/transaction.js";
import { flushResponseCacheAfterCommit } from "../utils/clear-caches-after-commit.js";
import { ItemsService } from "./items.js";
import { RateLimiterRes, createRateLimiter } from "../rate-limiter.js";
import { getSecret } from "../utils/get-secret.js";
import { SettingsService } from "./settings.js";
import { verifyJWT } from "../utils/jwt.js";
import { Url } from "../utils/url.js";
import { MailService } from "./mail/index.js";
import { useEnv } from "@directus/env";
import { ForbiddenError, HitRateLimitError, InvalidPayloadError, RecordNotUniqueError } from "@directus/errors";
import Joi from "joi";
import { FailedValidationError } from "@directus/validation";
import jwt from "jsonwebtoken";

//#region src/services/user-identities.ts
const env = useEnv();
const logger = useLogger();
/**
* Point 20 A: a verification mail spends the account's login attempts, in the
* `RATE_LIMITER_DURATION` window; a login's budget, never suspending.
*/
const verificationMailLimiter = createRateLimiter("RATE_LIMITER", { keyPrefix: "identity-verification" });
/**
* Point 1 B: an account's first identity first, the one flagged `primary`,
* else the oldest, the smaller id on a tie; `findFirstIdentity` of
* `@directus/utils` orders identities read in memory the same way.
*/
const FIRST_IDENTITY_ORDER = [
	{
		column: "primary",
		order: "desc"
	},
	{
		column: "date_created",
		order: "asc"
	},
	{
		column: "id",
		order: "asc"
	}
];
/** The only key of an identity its owner writes after it is added */
const PATCHABLE_IDENTITY_KEYS = ["primary"];
/**
* Rule 15 B: the keys a write changes the account's identities by; the SSO
* fields and a rotated refresh token flush nothing, sso-identity flushing on
* a changed address itself. 94 A: `verified` decides `verified_email`.
*/
const FLUSHING_IDENTITY_KEYS = [
	"kind",
	"value",
	"primary",
	"user",
	"verified"
];
/** 79 B, 88 A': the user is the aggregate of its identities */
const IDENTITY_WRITE_FLOWS_REASON = "Only the register, login and invite flows write an identity";
/** Point 6 C: a nested or direct identity update writes `primary` only */
function refuseUnpatchableIdentityKeys(identityRows) {
	for (const identityRow of identityRows) {
		const refusedKey = Object.keys(identityRow).find((identityKey) => {
			return identityKey !== "id" && !PATCHABLE_IDENTITY_KEYS.includes(identityKey);
		});
		if (refusedKey !== void 0) throw new InvalidPayloadError({ reason: `You can't change the ${JSON.stringify(refusedKey)} value manually` });
	}
	refuseNonBooleanPrimary(identityRows);
}
/** Point 18 A: Directus casts no type on write, a string "false" is truthy */
function refuseNonBooleanPrimary(identityRows) {
	if (identityRows.find((identityRow) => {
		return identityRow.primary !== void 0 && typeof identityRow.primary !== "boolean";
	}) !== void 0) throw new InvalidPayloadError({ reason: "\"primary\" must be a boolean" });
}
/**
* 101 A: an account holding identities keeps one flagged primary; flagging
* another identity primary unflags it.
*
* @throws InvalidPayloadError naming the primary identity a row unflags
*/
function refusePrimaryUnflag(storedRows, updatedRows) {
	const unflaggedRow = storedRows.find((storedRow) => {
		return storedRow.primary && updatedRows.some((updatedRow) => {
			return String(updatedRow.id) === String(storedRow.id) && updatedRow.primary === false;
		});
	});
	if (unflaggedRow !== void 0) throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(unflaggedRow.id)} is the account's primary identity: flag another one primary instead` });
}
/** 102 B: an account holding several identities flags one of them */
const UNFLAGGED_ACCOUNT_REASON = "An account with several identities flags one of them \"primary\"";
/** 102 B: an account flags one identity primary, never two */
const DOUBLY_FLAGGED_REASON = "An account flags only one of its identities \"primary\"";
/** 102 B: the identity rows of one account flag at most one primary */
function refuseDoublyFlaggedPrimary(accountRows) {
	if (accountRows.filter(({ primary }) => primary === true).length > 1) throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
}
const VERIFICATION_RECORD_KEYS = ["date_verified", "user_verified"];
/** 92 C: an unverified identity holds no record of who verified it, nor when */
function refuseUnverifiedVerificationRecord(unverifiedRows) {
	for (const identityRow of unverifiedRows) {
		const recordKey = VERIFICATION_RECORD_KEYS.find((verificationKey) => {
			return identityRow[verificationKey] !== void 0 && identityRow[verificationKey] !== null;
		});
		if (recordKey !== void 0) throw new InvalidPayloadError({ reason: `An unverified identity holds no ${JSON.stringify(recordKey)}` });
	}
}
/** Point 19 A: the address is the identity's `value` */
function refuseInvalidEmails(emailAddresses) {
	const emailSchema = Joi.string().email().required();
	for (const emailAddress of emailAddresses) {
		const { error } = emailSchema.validate(emailAddress);
		if (error) throw new FailedValidationError({
			field: "value",
			type: "email",
			path: []
		});
	}
}
/**
* Point 2 A: the identity rules hold for every writer of
* `directus_user_identities`, the users endpoints, an extension or a flow.
*/
var UserIdentitiesService = class UserIdentitiesService extends ItemsService {
	constructor(options) {
		super(IDENTITIES_COLLECTION, options);
	}
	/** Point 1 B: the identity the account is shown and mailed by */
	async readFirstIdentity(userId) {
		return await this.knex.select("*").from(IDENTITIES_COLLECTION).where("user", userId).orderBy(FIRST_IDENTITY_ORDER).first();
	}
	/**
	* Point 8 A: the address an account is mailed at, from its first identity
	* holding one: 78 D, an identity's `email`.
	*/
	async readPasswordAddress(userId) {
		return (await this.knex.select("email").from(IDENTITIES_COLLECTION).where("user", userId).orderBy(FIRST_IDENTITY_ORDER)).find((identityRow) => identityRow.email)?.email ?? null;
	}
	/**
	* The email identity a password login is made with: a verified one, or the
	* account's first identity whatever its `verified`. One statement reads the
	* account's identities in the first-identity order.
	*/
	async readPasswordLoginIdentity(emailAddress) {
		const loweredAddress = emailAddress.toLowerCase();
		const accountRows = await this.knex.select("*").from(IDENTITIES_COLLECTION).whereIn("user", this.knex.select("user").from(IDENTITIES_COLLECTION).where("kind", EMAIL_IDENTITY_KIND).andWhereRaw("LOWER(??) = LOWER(?)", ["value", emailAddress])).orderBy(FIRST_IDENTITY_ORDER);
		const emailIdentity = accountRows.find((accountRow) => {
			return accountRow.kind === EMAIL_IDENTITY_KIND && accountRow.value.toLowerCase() === loweredAddress;
		});
		if (emailIdentity?.verified || emailIdentity === accountRows[0]) return emailIdentity;
	}
	/**
	* An address belongs to one account only, case aside.
	*
	* @throws RecordNotUniqueError
	*/
	async checkUniqueEmails(emailAddresses) {
		const loweredAddresses = emailAddresses.map((emailAddress) => {
			return emailAddress.toLowerCase();
		});
		const duplicates = loweredAddresses.filter((value, index, array) => {
			return array.indexOf(value) !== index;
		});
		if (duplicates.length) throw new RecordNotUniqueError({
			collection: IDENTITIES_COLLECTION,
			field: "value",
			value: `[${String(duplicates)}]`
		});
		if ((await this.knex.select("value").from(IDENTITIES_COLLECTION).where("kind", EMAIL_IDENTITY_KIND).whereRaw(`LOWER(??) IN (${emailAddresses.map(() => "LOWER(?)")})`, ["value", ...emailAddresses])).length) throw new RecordNotUniqueError({
			collection: IDENTITIES_COLLECTION,
			field: "value",
			value: `[${String(loweredAddresses)}]`
		});
	}
	async createMany(data, opts = {}) {
		let firstIdentityRows = [];
		try {
			if (this.accountability !== null && this.accountability.admin !== true) throw new InvalidPayloadError({ reason: IDENTITY_WRITE_FLOWS_REASON });
			refuseNonBooleanPrimary(data);
			refuseUnverifiedVerificationRecord(data.filter((identityRow) => {
				return identityRow.verified !== true;
			}));
			const emailAddresses = data.filter((identityRow) => identityRow.kind === EMAIL_IDENTITY_KIND).map((identityRow) => identityRow.value);
			if (emailAddresses.length > 0) {
				refuseInvalidEmails(emailAddresses);
				await this.checkUniqueEmails(emailAddresses);
			}
			firstIdentityRows = await this.readFirstIdentityRows(data, opts.createdParentKeys ?? []);
		} catch (error) {
			opts.preMutationError ??= error;
		}
		const addressedData = data.map((sentRow) => {
			const identityRow = firstIdentityRows.includes(sentRow) ? {
				...sentRow,
				primary: true
			} : sentRow;
			const stampedRow = identityRow.verified === true ? this.stampVerification(identityRow) : identityRow;
			return stampedRow.kind === EMAIL_IDENTITY_KIND ? {
				...stampedRow,
				email: stampedRow.value ?? null
			} : stampedRow;
		});
		const writtenKeys = await super.createMany(addressedData, opts);
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* 102 B: the created rows each account flags one of. An account flagging
	* none is read: holding no identity yet, its one row is flagged primary.
	* 121 A: an account the same create inserted holds none, so is not read.
	*
	* @throws InvalidPayloadError naming an account flagging two rows, or an
	* empty account given several rows none flagged
	*/
	async readFirstIdentityRows(createdRows, createdAccountKeys) {
		const createdAccounts = createdAccountKeys.map((accountKey) => {
			return String(accountKey).toLowerCase();
		});
		const isStoredAccount = (accountKey) => {
			return !createdAccounts.includes(accountKey.toLowerCase());
		};
		const rowsByAccount = /* @__PURE__ */ new Map();
		for (const createdRow of createdRows) {
			if (createdRow.user === void 0 || createdRow.user === null) continue;
			const accountKey = String(createdRow.user);
			rowsByAccount.set(accountKey, [...rowsByAccount.get(accountKey) ?? [], createdRow]);
		}
		for (const accountRows of rowsByAccount.values()) refuseDoublyFlaggedPrimary(accountRows);
		const flaggedStoredAccounts = [...rowsByAccount.entries()].filter(([, accountRows]) => {
			return accountRows.some(({ primary }) => primary === true);
		}).map(([accountKey]) => accountKey).filter(isStoredAccount);
		if (flaggedStoredAccounts.length > 0) {
			if ((await this.knex.distinct("user").from(IDENTITIES_COLLECTION).whereIn("user", flaggedStoredAccounts).where("primary", true)).length > 0) throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		}
		const unflaggedAccounts = [...rowsByAccount.entries()].filter(([, accountRows]) => {
			return !accountRows.some(({ primary }) => primary === true);
		}).map(([accountKey]) => accountKey);
		if (unflaggedAccounts.length === 0) return [];
		const unflaggedStoredAccounts = unflaggedAccounts.filter(isStoredAccount);
		const heldAccounts = (unflaggedStoredAccounts.length > 0 ? await this.knex.distinct("user").from(IDENTITIES_COLLECTION).whereIn("user", unflaggedStoredAccounts) : []).map(({ user }) => {
			return String(user).toLowerCase();
		});
		return unflaggedAccounts.filter((accountKey) => {
			return !heldAccounts.includes(accountKey.toLowerCase());
		}).map((accountKey) => {
			const [onlyRow, ...otherRows] = rowsByAccount.get(accountKey);
			if (otherRows.length > 0) throw new InvalidPayloadError({ reason: UNFLAGGED_ACCOUNT_REASON });
			return onlyRow;
		});
	}
	async updateGroups(groups, opts = {}) {
		for (const { data, keys } of groups) try {
			if (this.accountability !== null) refuseUnpatchableIdentityKeys([data]);
			if (data.verified === false) refuseUnverifiedVerificationRecord([data]);
		} catch (error) {
			opts.preMutationErrorsByKey ??= /* @__PURE__ */ new Map();
			for (const key of keys) if (!opts.preMutationErrorsByKey.has(String(key))) opts.preMutationErrorsByKey.set(String(key), error);
		}
		const stampedGroups = groups.map(({ keys, data }) => {
			return {
				keys,
				data: this.stampVerification(data)
			};
		});
		const writtenKeys = await super.updateGroups(stampedGroups, opts);
		if (groups.some(({ data }) => {
			return Object.keys(data).some((identityKey) => {
				return FLUSHING_IDENTITY_KEYS.includes(identityKey);
			});
		})) await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* 91 A': a verified write records when and by whom, unless it sends them;
	* an unverified one clears them.
	*/
	stampVerification(identityRow) {
		if (identityRow.verified === false) return {
			...identityRow,
			date_verified: null,
			user_verified: null
		};
		if (identityRow.verified !== true) return identityRow;
		return {
			...identityRow,
			date_verified: identityRow.date_verified === void 0 ? /* @__PURE__ */ new Date() : identityRow.date_verified,
			user_verified: identityRow.user_verified === void 0 ? this.accountability?.user ?? null : identityRow.user_verified
		};
	}
	/**
	* Rule 17 A: an identity flagged primary unflags the account's other ones,
	* in the update's transaction, whoever writes it: the partial unique index
	* holds one primary per account. 82 A': a flagged identity is verified,
	* unless its account holds none, then it is the account's oldest.
	*/
	async validateGroupsToUpdate(groups, trx) {
		const flaggedKeys = groups.filter(({ data }) => data.primary === true).flatMap(({ keys }) => keys);
		const unflaggedKeys = this.accountability === null ? [] : groups.filter(({ data }) => data.primary === false).flatMap(({ keys }) => keys);
		if (flaggedKeys.length === 0 && unflaggedKeys.length === 0) return;
		const accountRows = await trx.select("id", "user", "primary", "verified").from(IDENTITIES_COLLECTION).whereIn("user", trx.select("user").from(IDENTITIES_COLLECTION).whereIn("id", [...flaggedKeys, ...unflaggedKeys])).orderBy([{
			column: "date_created",
			order: "asc"
		}, {
			column: "id",
			order: "asc"
		}]);
		const flaggedIds = flaggedKeys.map(String);
		const flaggedAccounts = accountRows.filter((accountRow) => flaggedIds.includes(String(accountRow.id))).map(({ user }) => user);
		if (new Set(flaggedAccounts).size < flaggedAccounts.length) throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		refusePrimaryUnflag(accountRows.filter((accountRow) => {
			return !flaggedAccounts.includes(accountRow.user);
		}), unflaggedKeys.map((unflaggedKey) => {
			return {
				id: String(unflaggedKey),
				primary: false
			};
		}));
		for (const flaggedRow of accountRows) {
			if (!flaggedIds.includes(String(flaggedRow.id)) || flaggedRow.verified) continue;
			const ownRows = accountRows.filter((accountRow) => {
				return accountRow.user === flaggedRow.user;
			});
			if (ownRows.some((accountRow) => accountRow.verified) || ownRows[0] !== flaggedRow) throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(flaggedRow.id)} is not verified` });
		}
		const otherPrimaryRows = accountRows.filter((accountRow) => {
			return accountRow.primary && flaggedAccounts.includes(accountRow.user) && !flaggedIds.includes(String(accountRow.id));
		});
		if (otherPrimaryRows.length === 0) return;
		await new UserIdentitiesService({
			knex: trx,
			schema: this.schema,
			accountability: null
		}).updateMany(otherPrimaryRows.map(({ id }) => id), { primary: false });
	}
	async deleteMany(keys, opts = {}) {
		const writtenKeys = await super.deleteMany(keys, opts);
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* Point 6 A: an account keeps at least one identity, 101 A its primary
	* one. Rule 14 A: its rows are locked in the delete's transaction, so of
	* two deletes of an account's last two identities, the one committing
	* second is refused.
	*
	* @throws InvalidPayloadError naming the account's last or primary identity
	*/
	async validateKeysToDelete(keys, _opts, trx) {
		const accountRows = await trx.select("id", "user", "primary").from(IDENTITIES_COLLECTION).whereIn("user", trx.select("user").from(IDENTITIES_COLLECTION).whereIn("id", keys)).forUpdate();
		const deletedIds = keys.map((key) => String(key).toLowerCase());
		const lastRow = accountRows.find((accountRow) => {
			return deletedIds.includes(accountRow.id) && accountRows.every((keptRow) => {
				return keptRow.user !== accountRow.user || deletedIds.includes(keptRow.id);
			});
		});
		if (lastRow !== void 0) throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(lastRow.id)} is the account's last identity` });
		const deletedPrimaryRow = accountRows.find((accountRow) => {
			return accountRow.primary && deletedIds.includes(accountRow.id);
		});
		if (deletedPrimaryRow !== void 0) throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(deletedPrimaryRow.id)} is the account's primary identity: flag another one primary first` });
	}
	/**
	* Point 6 C: adds an email identity to the account, unverified and not
	* primary. Point 29.1 A: it mails the address a token verifying it only
	* when EMAIL_VERIFICATION_ON_IDENTITY_ADD is true. Point 14 B: it takes
	* no password, `PATCH /users/me` sets one.
	*
	* @returns the id of the identity added
	*/
	async addEmailIdentity(userId, emailAddress) {
		refuseInvalidEmails([emailAddress]);
		await this.checkUniqueEmails([emailAddress]);
		const mailsVerification = env["EMAIL_VERIFICATION_ON_IDENTITY_ADD"] === true;
		if (mailsVerification) await this.spendVerificationMail(userId);
		const identityId = await transaction(this.knex, async (trx) => {
			return await systemIdentitiesService({
				knex: trx,
				schema: this.schema
			}).createOne({
				user: userId,
				kind: EMAIL_IDENTITY_KIND,
				value: emailAddress,
				verified: false,
				primary: false
			});
		});
		if (mailsVerification) this.mailIdentityVerification(identityId, emailAddress);
		return identityId;
	}
	/**
	* Point 20 A: mails the token verifying one of the account's unverified
	* email identities.
	*
	* @throws ForbiddenError when the identity isn't the account's
	* @throws InvalidPayloadError when it is no email identity, or verified
	* @throws HitRateLimitError past the account's login attempts
	*/
	async requestIdentityVerification(userId, identityId) {
		const userIdentities = await this.knex.select("id", "kind", "value", "verified").from(IDENTITIES_COLLECTION).where("user", userId);
		refuseForeignIdentity(userIdentities, identityId);
		const mailedIdentity = userIdentities.find((userIdentity) => userIdentity.id === identityId);
		if (mailedIdentity.kind !== EMAIL_IDENTITY_KIND) throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(identityId)} has no address to verify` });
		if (mailedIdentity.verified) throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(identityId)} is verified already` });
		await this.spendVerificationMail(userId);
		this.mailIdentityVerification(identityId, mailedIdentity.value);
	}
	/**
	* Point 20 A: the mailed token comes back, the address it reached is
	* verified.
	*
	* @throws ForbiddenError for another token's scope
	* @throws InvalidPayloadError when the identity is gone
	*/
	async verifyEmailIdentity(token) {
		const { identity: identityId, scope } = verifyJWT(token, getSecret());
		if (scope !== "identity-verification") throw new ForbiddenError({ reason: "Not an identity verification token" });
		await transaction(this.knex, async (trx) => {
			if (!await trx.select("id").from(IDENTITIES_COLLECTION).where({
				id: identityId,
				kind: EMAIL_IDENTITY_KIND
			}).first()) throw new InvalidPayloadError({ reason: "Invalid verification code" });
			await systemIdentitiesService({
				knex: trx,
				schema: this.schema
			}).updateOne(identityId, { verified: true });
		});
	}
	async spendVerificationMail(userId) {
		const { auth_login_attempts: allowedAttempts } = await new SettingsService({
			knex: this.knex,
			schema: this.schema
		}).readSingleton({ fields: ["auth_login_attempts"] });
		if (allowedAttempts === null || allowedAttempts === void 0) return;
		verificationMailLimiter.points = allowedAttempts;
		try {
			await verificationMailLimiter.consume(userId);
		} catch (error) {
			if (error instanceof RateLimiterRes) throw new HitRateLimitError({
				limit: allowedAttempts,
				reset: new Date(Date.now() + error.msBeforeNext)
			});
			throw error;
		}
	}
	mailIdentityVerification(identityId, emailAddress) {
		const token = jwt.sign({
			identity: identityId,
			scope: "identity-verification"
		}, getSecret(), {
			expiresIn: env["EMAIL_VERIFICATION_TOKEN_TTL"],
			issuer: "directus"
		});
		const verificationUrl = new Url(env["PUBLIC_URL"]).addPath("users", "identities", "verify-email").setQuery("token", token).toString();
		new MailService({
			schema: this.schema,
			knex: this.knex,
			accountability: null
		}).send({
			to: emailAddress,
			subject: "Verify your email address",
			text: `Verify this address: ${verificationUrl}`
		}).catch((error) => {
			logger.error(error, `Could not send address verification mail`);
		});
	}
	/**
	* Point 6 C: an identity's `primary` is written, never its `value`. The
	* account's other identity flagged `primary` loses the flag.
	*
	* @throws ForbiddenError when the identity isn't the account's
	* @throws InvalidPayloadError on any key but `primary`, or unflagging the
	* account's primary identity (101 A)
	*/
	async updateAccountIdentity(userId, identityId, data) {
		refuseUnpatchableIdentityKeys([data]);
		await transaction(this.knex, async (trx) => {
			const userIdentities = await this.lockAccountIdentity(trx, userId, identityId);
			if (data.primary === void 0) return;
			refusePrimaryUnflag(userIdentities, [{
				...data,
				id: identityId
			}]);
			await systemIdentitiesService({
				knex: trx,
				schema: this.schema
			}).updateOne(identityId, { primary: data.primary });
		});
	}
	/**
	* Point 4: removes one of the account's identities and the sessions it
	* opened.
	*
	* @throws ForbiddenError when the identity isn't the account's
	* @throws InvalidPayloadError when it is the account's last or primary
	* identity (101 A)
	*/
	async removeAccountIdentity(userId, identityId) {
		await transaction(this.knex, async (trx) => {
			await this.lockAccountIdentity(trx, userId, identityId);
			await systemIdentitiesService({
				knex: trx,
				schema: this.schema
			}).deleteOne(identityId);
		});
	}
	/**
	* Locks the account's identities in the transaction, so two writes of
	* them run one after the other.
	*
	* @throws ForbiddenError when the identity isn't the account's
	*/
	async lockAccountIdentity(trx, userId, identityId) {
		const userIdentities = await trx.select("id", "primary").from(IDENTITIES_COLLECTION).where("user", userId).forUpdate();
		refuseForeignIdentity(userIdentities, identityId);
		return userIdentities;
	}
};
function refuseForeignIdentity(userIdentities, identityId) {
	if (!userIdentities.some((userIdentity) => userIdentity.id === identityId)) throw new ForbiddenError({ reason: `The identity ${JSON.stringify(identityId)} isn't one of the account's` });
}
/**
* Null accountability: an identity write the account's owner asked through
* its own endpoints, checked there, writes no revision.
*/
function systemIdentitiesService(context) {
	return new UserIdentitiesService({
		knex: context.knex,
		schema: context.schema,
		accountability: null
	});
}

//#endregion
export { DOUBLY_FLAGGED_REASON, IDENTITY_WRITE_FLOWS_REASON, UNFLAGGED_ACCOUNT_REASON, UserIdentitiesService, refuseDoublyFlaggedPrimary, refuseInvalidEmails, refuseNonBooleanPrimary, refusePrimaryUnflag, refuseUnpatchableIdentityKeys, refuseUnverifiedVerificationRecord, systemIdentitiesService };