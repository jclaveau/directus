import { EMAILS_COLLECTION } from "../auth/utils/user-emails.js";
import { transaction } from "../utils/transaction.js";
import { flushResponseCacheAfterCommit } from "../utils/clear-caches-after-commit.js";
import { ItemsService } from "./items.js";
import { readWrittenUserId, readWrittenUserIds, refuseStaleReauthentication } from "../auth/utils/reauthentication.js";
import { recordAuthEvents } from "./auth-events.js";
import { ErrorCode, ForbiddenError, InvalidPayloadError, RecordNotUniqueError, createError } from "@directus/errors";
import Joi from "joi";
import { FailedValidationError } from "@directus/validation";

//#region src/services/user-emails.ts
/** 153 A: the account adding the address already holds it */
const AddressVerifiedOnThisAccountError = createError(ErrorCode.RecordNotUnique, ({ value }) => `${JSON.stringify(value)} is already an address of this account.`, 400);
/** 153 A: another account holds the address */
const AddressVerifiedOnOtherAccountError = createError(ErrorCode.RecordNotUnique, ({ value }) => `${JSON.stringify(value)} is already linked to another account.`, 400);
/**
* Point 1 B: an account's first address first, the one flagged `primary`,
* else the oldest, the smaller id on a tie; `findPrimaryEmail` of
* `@directus/utils` orders addresses read in memory the same way.
*/
const FIRST_EMAIL_ORDER = [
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
/** The only key of an address its owner writes after it is added */
const PATCHABLE_EMAIL_KEYS = ["primary"];
/**
* Rule 15 B: the keys a write changes the account's addresses by. 94 A:
* `verified` decides `verified_address`.
*/
const FLUSHING_EMAIL_KEYS = [
	"address",
	"primary",
	"user",
	"verified"
];
/** 79 B, 88 A': the user is the aggregate of its addresses */
const EMAIL_WRITE_FLOWS_REASON = "Only the register, login and invite flows write an address";
/** Point 6 C: a nested or direct address update writes `primary` only */
function refuseUnpatchableEmailKeys(addressRows) {
	for (const addressRow of addressRows) {
		const refusedKey = Object.keys(addressRow).find((addressKey) => {
			return addressKey !== "id" && !PATCHABLE_EMAIL_KEYS.includes(addressKey);
		});
		if (refusedKey !== void 0) throw new InvalidPayloadError({ reason: `You can't change the ${JSON.stringify(refusedKey)} value manually` });
	}
	refuseNonBooleanPrimary(addressRows);
}
/** Point 18 A: Directus casts no type on write, a string "false" is truthy */
function refuseNonBooleanPrimary(addressRows) {
	if (addressRows.find((addressRow) => {
		return addressRow.primary !== void 0 && typeof addressRow.primary !== "boolean";
	}) !== void 0) throw new InvalidPayloadError({ reason: "\"primary\" must be a boolean" });
}
/**
* 101 A: an account holding addresses keeps one flagged primary; flagging
* another address primary unflags it.
*
* @throws InvalidPayloadError naming the primary address a row unflags
*/
function refusePrimaryUnflag(storedRows, updatedRows) {
	const unflaggedRow = storedRows.find((storedRow) => {
		return storedRow.primary && updatedRows.some((updatedRow) => {
			return String(updatedRow.id).toLowerCase() === String(storedRow.id).toLowerCase() && updatedRow.primary === false;
		});
	});
	if (unflaggedRow !== void 0) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(unflaggedRow.id)} is the account's primary address: flag another one primary instead` });
}
/** 102 B: an account holding several addresses flags one of them */
const UNFLAGGED_ACCOUNT_REASON = "An account with several addresses flags one of them \"primary\"";
/** 102 B: an account flags one address primary, never two */
const DOUBLY_FLAGGED_REASON = "An account flags only one of its addresses \"primary\"";
/** 102 B: the address rows of one account flag at most one primary */
function refuseDoublyFlaggedPrimary(accountRows) {
	if (accountRows.filter(({ primary }) => primary === true).length > 1) throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
}
const VERIFICATION_RECORD_KEYS = ["date_verified", "user_verified"];
/** 92 C: an unverified address holds no record of who verified it, nor when */
function refuseUnverifiedVerificationRecord(unverifiedRows) {
	for (const addressRow of unverifiedRows) {
		const recordKey = VERIFICATION_RECORD_KEYS.find((verificationKey) => {
			return addressRow[verificationKey] !== void 0 && addressRow[verificationKey] !== null;
		});
		if (recordKey !== void 0) throw new InvalidPayloadError({ reason: `An unverified address holds no ${JSON.stringify(recordKey)}` });
	}
}
function refuseInvalidEmails(emailAddresses) {
	const emailSchema = Joi.string().email().required();
	for (const emailAddress of emailAddresses) {
		const { error } = emailSchema.validate(emailAddress);
		if (error) throw new FailedValidationError({
			field: "address",
			type: "email",
			path: []
		});
	}
}
/**
* Point 2 A: the address rules hold for every writer of
* `directus_user_emails`, the users endpoints, an extension or a flow.
*/
var UserEmailsService = class UserEmailsService extends ItemsService {
	constructor(options) {
		super(EMAILS_COLLECTION, options);
	}
	/** Point 8 A: the address an account is shown by, verified or not */
	async readPrimaryAddress(userId) {
		return await this.readFirstAddress({ user: userId });
	}
	/** 171 A: a mail sent to the account waits for a verified address */
	async readMailAddress(userId) {
		return await this.readFirstAddress({
			user: userId,
			verified: true
		});
	}
	async readFirstAddress(addressFilter) {
		return (await this.knex.select("address").from(EMAILS_COLLECTION).where(addressFilter).orderBy(FIRST_EMAIL_ORDER).first())?.address ?? null;
	}
	/**
	* An address belongs to one account only, case aside.
	*
	* @throws RecordNotUniqueError on an address sent twice
	* @throws AddressVerifiedOnThisAccountError or
	* AddressVerifiedOnOtherAccountError on an address held already, after
	* whose account holds it
	*/
	async checkUniqueEmails(emailRows) {
		const emailAddresses = emailRows.map((emailRow) => emailRow.address);
		const duplicates = emailAddresses.map((emailAddress) => {
			return emailAddress.toLowerCase();
		}).filter((value, index, array) => {
			return array.indexOf(value) !== index;
		});
		if (duplicates.length) throw new RecordNotUniqueError({
			collection: EMAILS_COLLECTION,
			field: "address",
			value: JSON.stringify(duplicates)
		});
		const heldRow = (await this.knex.select("user", "address").from(EMAILS_COLLECTION).whereRaw(`LOWER(??) IN (${emailAddresses.map(() => "LOWER(?)")})`, ["address", ...emailAddresses]))[0];
		if (heldRow) throw new (readWrittenUserId(emailRows.find((emailRow) => {
			return emailRow.address.toLowerCase() === heldRow.address.toLowerCase();
		})?.user) === heldRow.user ? AddressVerifiedOnThisAccountError : AddressVerifiedOnOtherAccountError)({
			collection: EMAILS_COLLECTION,
			field: "address",
			value: heldRow.address
		});
	}
	async createMany(data, opts = {}) {
		let firstEmailRows = [];
		try {
			if (this.accountability !== null && this.accountability.admin !== true) throw new InvalidPayloadError({ reason: EMAIL_WRITE_FLOWS_REASON });
			await refuseStaleReauthentication(this.knex, this.accountability, readWrittenUserIds(data));
			refuseNonBooleanPrimary(data);
			refuseUnverifiedVerificationRecord(data.filter((addressRow) => {
				return addressRow.verified !== true;
			}));
			const emailRows = data.map((addressRow) => {
				return {
					user: addressRow.user,
					address: addressRow.address ?? ""
				};
			});
			if (emailRows.length > 0) {
				refuseInvalidEmails(emailRows.map(({ address }) => address));
				await this.checkUniqueEmails(emailRows);
			}
			firstEmailRows = await this.readFirstEmailRows(data, opts.createdParentKeys ?? []);
		} catch (error) {
			opts.preMutationError ??= error;
		}
		const stampedData = data.map((sentRow) => {
			const addressRow = firstEmailRows.includes(sentRow) ? {
				...sentRow,
				primary: true
			} : sentRow;
			return addressRow.verified === true ? this.stampVerification(addressRow) : addressRow;
		});
		const writtenKeys = await super.createMany(stampedData, opts);
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* 102 B: the created rows each account flags one of. An account flagging
	* none is read: holding no address yet, its one row is flagged primary.
	* 121 A: an account the same create inserted holds none, so is not read.
	*
	* @throws InvalidPayloadError naming an account flagging two rows, or an
	* empty account given several rows none flagged
	*/
	async readFirstEmailRows(createdRows, createdAccountKeys) {
		const createdAccounts = createdAccountKeys.map((accountKey) => {
			return String(accountKey).toLowerCase();
		});
		const isStoredAccount = (accountKey) => {
			return !createdAccounts.includes(accountKey.toLowerCase());
		};
		const rowsByAccount = /* @__PURE__ */ new Map();
		for (const createdRow of createdRows) {
			const accountKey = readWrittenUserId(createdRow.user);
			if (accountKey === void 0) continue;
			rowsByAccount.set(accountKey, [...rowsByAccount.get(accountKey) ?? [], createdRow]);
		}
		for (const accountRows of rowsByAccount.values()) refuseDoublyFlaggedPrimary(accountRows);
		const flaggedStoredAccounts = [...rowsByAccount.entries()].filter(([, accountRows]) => {
			return accountRows.some(({ primary }) => primary === true);
		}).map(([accountKey]) => accountKey).filter(isStoredAccount);
		if (flaggedStoredAccounts.length > 0) {
			if ((await this.knex.distinct("user").from(EMAILS_COLLECTION).whereIn("user", flaggedStoredAccounts).where("primary", true)).length > 0) throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		}
		const unflaggedAccounts = [...rowsByAccount.entries()].filter(([, accountRows]) => {
			return !accountRows.some(({ primary }) => primary === true);
		}).map(([accountKey]) => accountKey);
		if (unflaggedAccounts.length === 0) return [];
		const unflaggedStoredAccounts = unflaggedAccounts.filter(isStoredAccount);
		const heldAccounts = (unflaggedStoredAccounts.length > 0 ? await this.knex.distinct("user").from(EMAILS_COLLECTION).whereIn("user", unflaggedStoredAccounts) : []).map(({ user }) => {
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
			if (this.accountability !== null) refuseUnpatchableEmailKeys([data]);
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
			return Object.keys(data).some((addressKey) => {
				return FLUSHING_EMAIL_KEYS.includes(addressKey);
			});
		})) await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* 91 A': a verified write records when and by whom, unless it sends them;
	* an unverified one clears them.
	*/
	stampVerification(addressRow) {
		if (addressRow.verified === false) return {
			...addressRow,
			date_verified: null,
			user_verified: null
		};
		if (addressRow.verified !== true) return addressRow;
		return {
			...addressRow,
			date_verified: addressRow.date_verified === void 0 ? (/* @__PURE__ */ new Date()).toISOString() : addressRow.date_verified,
			user_verified: addressRow.user_verified === void 0 ? this.accountability?.user ?? null : addressRow.user_verified
		};
	}
	/**
	* Rule 17 A: an address flagged primary unflags the account's other ones,
	* in the update's transaction, whoever writes it: the partial unique index
	* holds one primary per account. 82 A': a flagged address is verified,
	* unless its account holds none, then it is the account's oldest.
	*/
	async validateGroupsToUpdate(groups, trx) {
		const flaggedKeys = groups.filter(({ data }) => data.primary === true).flatMap(({ keys }) => keys);
		const unflaggedKeys = this.accountability === null ? [] : groups.filter(({ data }) => data.primary === false).flatMap(({ keys }) => keys);
		if (flaggedKeys.length === 0 && unflaggedKeys.length === 0) return;
		const accountRows = await trx.select("id", "user", "primary", "verified").from(EMAILS_COLLECTION).whereIn("user", trx.select("user").from(EMAILS_COLLECTION).whereIn("id", [...flaggedKeys, ...unflaggedKeys])).orderBy([{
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
			if (ownRows.some((accountRow) => accountRow.verified) || ownRows[0] !== flaggedRow) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(flaggedRow.id)} is not verified` });
		}
		const otherPrimaryRows = accountRows.filter((accountRow) => {
			return accountRow.primary && flaggedAccounts.includes(accountRow.user) && !flaggedIds.includes(String(accountRow.id));
		});
		if (otherPrimaryRows.length === 0) return;
		await new UserEmailsService({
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
	* Point 6 C: an address's `primary` is written, never the address. The
	* account's other one flagged `primary` loses the flag.
	*
	* @throws ForbiddenError when the address isn't the account's
	* @throws InvalidPayloadError on any key but `primary`, or unflagging the
	* account's primary address (101 A)
	*/
	async updateAccountEmail(userId, emailId, data) {
		refuseUnpatchableEmailKeys([data]);
		await transaction(this.knex, async (trx) => {
			const accountRows = await this.lockAccountEmail(trx, userId, emailId);
			if (data.primary === void 0) return;
			refusePrimaryUnflag(accountRows, [{
				...data,
				id: emailId
			}]);
			await systemEmailsService({
				knex: trx,
				schema: this.schema
			}).updateOne(emailId, { primary: data.primary });
		});
	}
	/**
	* @throws ReauthenticationRequiredError
	* @throws ForbiddenError when the address isn't the account's
	* @throws InvalidPayloadError when it is its last or primary address
	*/
	async removeAccountEmail(userId, emailId) {
		await refuseStaleReauthentication(this.knex, this.accountability, [userId]);
		await transaction(this.knex, async (trx) => {
			await this.lockAccountEmail(trx, userId, emailId);
			await systemEmailsService({
				knex: trx,
				schema: this.schema
			}).deleteOne(emailId);
		});
	}
	/**
	* Locks the account's addresses in the transaction, so two writes of them
	* run one after the other.
	*
	* @throws ForbiddenError when the address isn't the account's
	*/
	async lockAccountEmail(trx, userId, emailId) {
		const accountRows = await trx.select("id", "user", "primary").from(EMAILS_COLLECTION).where("user", userId).forUpdate();
		const lowerId = emailId.toLowerCase();
		if (!accountRows.some(({ id }) => id === lowerId)) throw new ForbiddenError({ reason: `The address ${JSON.stringify(emailId)} isn't one of the account's` });
		return accountRows;
	}
	/**
	* Point 6 A: an account keeps at least one address, 101 A its primary
	* one. Rule 14 A: its rows are locked in the delete's transaction, so of
	* two deletes of an account's last two addresses, the one committing
	* second is refused.
	*
	* @throws InvalidPayloadError naming the account's last or primary address
	*/
	async validateKeysToDelete(keys, _opts, trx) {
		const accountRows = await trx.select("id", "user", "primary", "address").from(EMAILS_COLLECTION).whereIn("user", trx.select("user").from(EMAILS_COLLECTION).whereIn("id", keys)).forUpdate();
		const deletedIds = keys.map((key) => String(key).toLowerCase());
		await refuseStaleReauthentication(trx, this.accountability, accountRows.filter((accountRow) => deletedIds.includes(accountRow.id)).map(({ user }) => user));
		const lastRow = accountRows.find((accountRow) => {
			return deletedIds.includes(accountRow.id) && accountRows.every((keptRow) => {
				return keptRow.user !== accountRow.user || deletedIds.includes(keptRow.id);
			});
		});
		if (lastRow !== void 0) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(lastRow.id)} is the account's last address` });
		const deletedPrimaryRow = accountRows.find((accountRow) => {
			return accountRow.primary && deletedIds.includes(accountRow.id);
		});
		if (deletedPrimaryRow !== void 0) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(deletedPrimaryRow.id)} is the account's primary address: flag another one primary first` });
		await recordAuthEvents({
			knex: trx,
			schema: this.schema
		}, accountRows.filter((accountRow) => deletedIds.includes(accountRow.id)).map((accountRow) => {
			return {
				event: "address_remove",
				address: accountRow.address,
				from_user: accountRow.user
			};
		}));
	}
};
/**
* Null accountability: an address write the account's owner asked through its
* own endpoints, checked there, writes no revision.
*/
function systemEmailsService(context) {
	return new UserEmailsService({
		knex: context.knex,
		schema: context.schema,
		accountability: null
	});
}

//#endregion
export { AddressVerifiedOnOtherAccountError, AddressVerifiedOnThisAccountError, DOUBLY_FLAGGED_REASON, EMAIL_WRITE_FLOWS_REASON, UNFLAGGED_ACCOUNT_REASON, UserEmailsService, refuseDoublyFlaggedPrimary, refuseInvalidEmails, refuseNonBooleanPrimary, refusePrimaryUnflag, refuseUnpatchableEmailKeys, refuseUnverifiedVerificationRecord, systemEmailsService };