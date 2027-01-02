import { isEmpty, omit } from "../utils/lodash-es-used.js";
import { IDENTITIES_COLLECTION } from "../auth/utils/stored-user-identities.js";
import { EMAILS_COLLECTION, selectAddressProofs } from "../auth/utils/stored-user-emails.js";
import { isValidUuid } from "../utils/is-valid-uuid.js";
import { flushResponseCacheAfterCommit } from "../utils/clear-caches-after-commit.js";
import { isMissingPrimaryKey } from "../utils/is-primary-key.js";
import { validateUserKeys } from "../utils/validate-keys.js";
import { ItemsService } from "./items.js";
import { holdsSecondFactor } from "./tfa.js";
import { isSameKey, pickChangedValues, readChangedValues, readRelationKey, readSentRows } from "../utils/nested-row-changes.js";
import { readWrittenUserIds, refuseStaleReauthentication } from "../auth/utils/reauthentication.js";
import { createInTransaction, isDatedRow, writeCreationDates } from "../utils/dated-creates.js";
import { transactionEmittingActions } from "../utils/transaction-emitting-actions.js";
import { recordAuthEvents } from "./auth-events.js";
import { systemIdentitiesService } from "./user-identities.js";
import { ErrorCode, ForbiddenError, InvalidPayloadError, RecordNotUniqueError, createError } from "@directus/errors";
import Joi from "joi";
import { FailedValidationError } from "@directus/validation";

//#region src/services/user-emails.ts
/** 153 A: the account adding the address already holds it */
const AddressVerifiedOnThisAccountError = createError(ErrorCode.RecordNotUnique, ({ value }) => `${JSON.stringify(value)} is already an address of this account.`, 400);
/** 153 A: another account holds the address */
const AddressVerifiedOnOtherAccountError = createError(ErrorCode.RecordNotUnique, ({ value }) => `${JSON.stringify(value)} is already linked to another account.`, 400);
/** 153 A: which refusal `userId`, adding the address of `heldRow`, gets */
function createAddressVerifiedError(heldRow, userId, address) {
	return new (heldRow.user === userId ? AddressVerifiedOnThisAccountError : AddressVerifiedOnOtherAccountError)({
		collection: EMAILS_COLLECTION,
		field: "address",
		value: address
	});
}
/**
* Point 1 B: an account's first address first, the one flagged `contact`,
* else the oldest, the smaller id on a tie; `findContactEmail` of
* `@directus/utils` orders addresses read in memory the same way.
*/
const FIRST_EMAIL_ORDER = [
	{
		column: "contact",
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
const PATCHABLE_EMAIL_KEYS = ["contact"];
/** Rule 15 B: the keys a write changes the account's addresses by */
const FLUSHING_EMAIL_KEYS = [
	"address",
	"contact",
	"user"
];
/** 79 B, 88 A': the user is the aggregate of its addresses */
const EMAIL_WRITE_FLOWS_REASON = "Only the register, login and invite flows write an address";
/** Point 6 C: a nested or direct address update writes `contact` only */
function refuseUnpatchableEmailKeys(addressRows) {
	for (const addressRow of addressRows) {
		const refusedKey = Object.keys(addressRow).find((addressKey) => {
			return addressKey !== "id" && !PATCHABLE_EMAIL_KEYS.includes(addressKey);
		});
		if (refusedKey !== void 0) throw new InvalidPayloadError({ reason: `You can't change the ${JSON.stringify(refusedKey)} value manually` });
	}
	refuseNonBooleanContact(addressRows);
}
/** Point 18 A: Directus casts no type on write, a string "false" is truthy */
function refuseNonBooleanContact(addressRows) {
	if (addressRows.find((addressRow) => {
		return addressRow.contact !== void 0 && typeof addressRow.contact !== "boolean";
	}) !== void 0) throw new InvalidPayloadError({ reason: "\"contact\" must be a boolean" });
}
/**
* 101 A: an account holding addresses keeps one flagged contact; flagging
* another address contact unflags it.
*
* @throws InvalidPayloadError naming the contact address a row unflags
*/
function refuseContactUnflag(storedRows, updatedRows) {
	const unflaggedRow = storedRows.find((storedRow) => {
		return storedRow.contact && updatedRows.some((updatedRow) => {
			return String(updatedRow.id).toLowerCase() === String(storedRow.id).toLowerCase() && updatedRow.contact === false;
		});
	});
	if (unflaggedRow !== void 0) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(unflaggedRow.id)} is the account's contact address: flag another one contact instead` });
}
/** 102 B: an account holding several addresses flags one of them */
const UNFLAGGED_ACCOUNT_REASON = "An account with several addresses flags one of them \"contact\"";
/** 102 B: an account flags one address contact, never two */
const DOUBLY_FLAGGED_REASON = "An account flags only one of its addresses \"contact\"";
/** 102 B: the address rows of one account flag at most one contact */
function refuseDoublyFlaggedContact(accountRows) {
	if (accountRows.filter(({ contact }) => contact === true).length > 1) throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
}
const VERIFICATION_KEYS = [
	"verified",
	"date_verified",
	"user_verified"
];
/** 246 A: no column holds them, an import writes the mail-link identity */
function refuseVerificationKeys(addressRows) {
	if (addressRows.some((addressRow) => {
		return VERIFICATION_KEYS.some((addressKey) => addressKey in addressRow);
	})) throw new InvalidPayloadError({ reason: "An identity verifies an address: send its \"mail-link\" identity instead" });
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
* `directus_user_emails` through this service. A flow's item operations write
* through a plain `ItemsService` and skip them (#651).
*/
var UserEmailsService = class UserEmailsService extends ItemsService {
	/** 302 B: who the auth events of this service's writes name */
	requester;
	constructor(options) {
		super(EMAILS_COLLECTION, options);
		this.requester = options.requester ?? {
			user: this.accountability?.user ?? null,
			ip: this.accountability?.ip ?? null
		};
	}
	/** Point 8 A: the address an account is shown by, verified or not */
	async readContactAddress(userId) {
		return await this.readFirstAddress(userId);
	}
	/** 171 A: a mail sent to the account waits for a verified address */
	async readMailAddress(userId) {
		return await this.readFirstAddress(userId, true);
	}
	async readFirstAddress(userId, isProven = false) {
		const addressQuery = this.knex.select("address").from(EMAILS_COLLECTION).where("user", userId);
		if (isProven) addressQuery.whereExists(selectAddressProofs(this.knex));
		return (await addressQuery.orderBy(FIRST_EMAIL_ORDER).first())?.address ?? null;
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
		const duplicateAddresses = emailAddresses.map((emailAddress) => {
			return emailAddress.toLowerCase();
		}).filter((value, index, array) => {
			return array.indexOf(value) !== index;
		});
		if (duplicateAddresses.length) throw new RecordNotUniqueError({
			collection: EMAILS_COLLECTION,
			field: "address",
			value: JSON.stringify(duplicateAddresses)
		});
		const heldRow = (await this.knex.select("user", "address").from(EMAILS_COLLECTION).whereRaw(`LOWER(??) IN (${emailAddresses.map(() => "LOWER(?)")})`, ["address", ...emailAddresses]))[0];
		if (heldRow) throw createAddressVerifiedError(heldRow, readRelationKey(emailRows.find((emailRow) => {
			return emailRow.address.toLowerCase() === heldRow.address.toLowerCase();
		})?.user), heldRow.address);
	}
	async createMany(data, opts = {}) {
		const keepsDate = (addressRow) => {
			return isDatedRow(addressRow) && this.accountability?.admin === true;
		};
		if (!this.knex.isTransaction) return await createInTransaction(this.knex, opts, (trx, trxOpts) => {
			return new UserEmailsService({
				knex: trx,
				schema: this.schema,
				accountability: this.accountability,
				requester: this.requester
			}).createMany(data, trxOpts);
		});
		let firstEmailRows = [];
		try {
			if (this.accountability !== null && this.accountability.admin !== true) throw new InvalidPayloadError({ reason: EMAIL_WRITE_FLOWS_REASON });
			validateUserKeys(this.schema, data);
			await refuseStaleReauthentication(this.knex, this.accountability, readWrittenUserIds(data));
			refuseNonBooleanContact(data);
			refuseVerificationKeys(data);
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
		const flaggedData = data.map((addressRow) => {
			return firstEmailRows.includes(addressRow) ? {
				...addressRow,
				contact: true
			} : addressRow;
		});
		const writtenKeys = await super.createMany(flaggedData, opts);
		await writeCreationDates(this.knex, EMAILS_COLLECTION, flaggedData, writtenKeys, keepsDate);
		await this.recordAddedAddresses(flaggedData, writtenKeys, opts);
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* 302 B: the addresses added to an account that exists already. The creation
	* of an account tells its first ones.
	*/
	async recordAddedAddresses(createdRows, writtenKeys, { createdParentKeys = [], bypassEmitAction }) {
		const addedRows = createdRows.filter((createdRow, rowIndex) => {
			return !isMissingPrimaryKey(writtenKeys[rowIndex]) && !createdParentKeys.some((accountKey) => {
				return isSameKey(accountKey, readRelationKey(createdRow.user));
			});
		});
		await recordAuthEvents({
			knex: this.knex,
			schema: this.schema,
			requester: this.requester,
			bypassEmitAction
		}, addedRows.map((addedRow) => {
			return {
				event: "address_add",
				address: addedRow.address,
				to_user: readRelationKey(addedRow.user) ?? null
			};
		}));
	}
	/**
	* 102 B: the created rows each account flags one of. An account flagging
	* none is read: holding no address yet, its one row is flagged contact.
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
			const accountKey = readRelationKey(createdRow.user);
			if (accountKey === void 0) continue;
			rowsByAccount.set(accountKey, [...rowsByAccount.get(accountKey) ?? [], createdRow]);
		}
		for (const accountRows of rowsByAccount.values()) refuseDoublyFlaggedContact(accountRows);
		const flaggedStoredAccounts = [...rowsByAccount.entries()].filter(([, accountRows]) => {
			return accountRows.some(({ contact }) => contact === true);
		}).map(([accountKey]) => accountKey).filter(isStoredAccount);
		if (flaggedStoredAccounts.length > 0) {
			if ((await this.knex.distinct("user").from(EMAILS_COLLECTION).whereIn("user", flaggedStoredAccounts).where("contact", true)).length > 0) throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		}
		const unflaggedAccounts = [...rowsByAccount.entries()].filter(([, accountRows]) => {
			return !accountRows.some(({ contact }) => contact === true);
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
	/**
	* 247 C: what an admin's update changes. An export lists the address's
	* identities too, left out when they are the stored ones.
	*/
	async readChangedData(keys, data) {
		if (this.accountability?.admin !== true || Object.keys(data).every((addressKey) => {
			return addressKey === "id" || PATCHABLE_EMAIL_KEYS.includes(addressKey);
		})) return data;
		const changedData = await readChangedValues(this, EMAILS_COLLECTION, keys, data);
		const sentIdentities = Array.isArray(changedData["identities"]) ? readSentRows(changedData["identities"]) : null;
		if (sentIdentities === null || keys.length > 1 || !isValidUuid(String(keys[0]))) return changedData;
		const storedIdentities = await this.knex.select("*").from(IDENTITIES_COLLECTION).where("email", keys[0]);
		return sentIdentities.length === storedIdentities.length && storedIdentities.every((storedRow) => {
			return sentIdentities.some(({ row }) => {
				return isSameKey(row["id"], storedRow["id"]) && isEmpty(pickChangedValues(this.schema, IDENTITIES_COLLECTION, storedRow, row));
			});
		}) ? omit(changedData, "identities") : changedData;
	}
	async updateGroups(groups, opts = {}) {
		const changedGroups = [...groups];
		for (const [groupIndex, { data: sentData, keys }] of groups.entries()) try {
			const changedData = await this.readChangedData(keys, sentData);
			changedGroups[groupIndex] = {
				keys,
				data: changedData
			};
			if (this.accountability !== null) refuseUnpatchableEmailKeys([changedData]);
			refuseUnpatchableEmailKeys([Object.fromEntries(Object.entries(changedData).filter(([addressKey]) => {
				return VERIFICATION_KEYS.includes(addressKey);
			}))]);
		} catch (error) {
			opts.preMutationErrorsByKey ??= /* @__PURE__ */ new Map();
			for (const emailKey of keys) if (!opts.preMutationErrorsByKey.has(String(emailKey))) opts.preMutationErrorsByKey.set(String(emailKey), error);
		}
		const writtenKeys = await super.updateGroups(changedGroups, opts);
		if (changedGroups.some(({ data }) => {
			return Object.keys(data).some((addressKey) => {
				return FLUSHING_EMAIL_KEYS.includes(addressKey);
			});
		})) await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* Rule 17 A: an address flagged contact unflags the account's other ones,
	* in the update's transaction, whoever writes it: the partial unique index
	* holds one contact per account. 82 A': a flagged address is verified,
	* unless its account holds none, then it is the account's oldest; 332 A: an
	* account with a second factor has no such exception. 460 A: a move of the
	* session's own contact takes a recent proof, as its update does (455 A).
	*/
	async validateGroupsToUpdate(groups, trx, { bypassEmitAction }) {
		const flaggedKeys = groups.filter(({ data }) => data.contact === true).flatMap(({ keys }) => keys);
		const unflaggedKeys = this.accountability === null ? [] : groups.filter(({ data }) => data.contact === false).flatMap(({ keys }) => keys);
		if (flaggedKeys.length === 0 && unflaggedKeys.length === 0) return;
		const accountRows = await trx.select("id", "user", "contact", trx.raw("EXISTS ? AS ??", [selectAddressProofs(trx), "proven"])).from(EMAILS_COLLECTION).whereIn("user", trx.select("user").from(EMAILS_COLLECTION).whereIn("id", [...flaggedKeys, ...unflaggedKeys])).orderBy([{
			column: "date_created",
			order: "asc"
		}, {
			column: "id",
			order: "asc"
		}]);
		await refuseStaleReauthentication(trx, this.accountability, accountRows.map(({ user }) => user));
		const flaggedIds = flaggedKeys.map((flaggedKey) => {
			return String(flaggedKey).toLowerCase();
		});
		const flaggedAccounts = accountRows.filter((accountRow) => flaggedIds.includes(accountRow.id.toLowerCase())).map(({ user }) => user);
		if (new Set(flaggedAccounts).size < flaggedAccounts.length) throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		refuseContactUnflag(accountRows.filter((accountRow) => {
			return !flaggedAccounts.includes(accountRow.user);
		}), unflaggedKeys.map((unflaggedKey) => {
			return {
				id: String(unflaggedKey),
				contact: false
			};
		}));
		for (const flaggedRow of accountRows) {
			if (!flaggedIds.includes(flaggedRow.id.toLowerCase()) || flaggedRow.proven || flaggedRow.contact) continue;
			const ownRows = accountRows.filter((accountRow) => {
				return accountRow.user === flaggedRow.user;
			});
			if (ownRows.some((accountRow) => accountRow.proven) || ownRows[0] !== flaggedRow || await holdsSecondFactor(trx, flaggedRow.user)) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(flaggedRow.id)} is not verified` });
		}
		const otherContactRows = accountRows.filter((accountRow) => {
			return accountRow.contact && flaggedAccounts.includes(accountRow.user) && !flaggedIds.includes(accountRow.id.toLowerCase());
		});
		if (otherContactRows.length === 0) return;
		await new UserEmailsService({
			knex: trx,
			schema: this.schema,
			accountability: null
		}).updateMany(otherContactRows.map(({ id }) => id), { contact: false }, { bypassEmitAction });
	}
	async deleteMany(keys, opts = {}) {
		const writtenKeys = await super.deleteMany(keys, opts);
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* Point 6 C: an address's `contact` is written, never the address. The
	* account's other one flagged `contact` loses the flag.
	*
	* @throws ReauthenticationRequiredError when `contact` is sent from a
	* session that proved nothing lately (455 A)
	* @throws ForbiddenError when the address isn't the account's
	* @throws InvalidPayloadError on any key but `contact`, or unflagging the
	* account's contact address (101 A)
	*/
	async updateAccountEmail(userId, emailId, data) {
		refuseUnpatchableEmailKeys([data]);
		if (data.contact !== void 0) await refuseStaleReauthentication(this.knex, this.accountability, [userId]);
		await transactionEmittingActions(this.knex, async (trx, bypassEmitAction) => {
			const accountRows = await this.lockAccountEmail(trx, userId, emailId);
			if (data.contact === void 0) return;
			refuseContactUnflag(accountRows, [{
				...data,
				id: emailId
			}]);
			await systemEmailsService({
				knex: trx,
				schema: this.schema
			}).updateOne(emailId, { contact: data.contact }, { bypassEmitAction });
		});
	}
	/**
	* @throws ReauthenticationRequiredError
	* @throws ForbiddenError when the address isn't the account's
	* @throws InvalidPayloadError when it is its last or contact address
	*/
	async removeAccountEmail(userId, emailId) {
		await refuseStaleReauthentication(this.knex, this.accountability, [userId]);
		await transactionEmittingActions(this.knex, async (trx, bypassEmitAction) => {
			await this.lockAccountEmail(trx, userId, emailId);
			await systemEmailsService({
				knex: trx,
				schema: this.schema,
				requester: this.requester
			}).deleteOne(emailId, { bypassEmitAction });
		});
	}
	/**
	* Locks the account's addresses in the transaction, so two writes of them
	* run one after the other.
	*
	* @throws ForbiddenError when the address isn't the account's
	*/
	async lockAccountEmail(trx, userId, emailId) {
		const accountRows = await trx.select("id", "user", "contact").from(EMAILS_COLLECTION).where("user", userId).forUpdate();
		const lowerId = emailId.toLowerCase();
		if (!accountRows.some(({ id }) => id === lowerId)) throw new ForbiddenError({ reason: `The address ${JSON.stringify(emailId)} isn't one of the account's` });
		return accountRows;
	}
	/**
	* Point 6 A: an account keeps at least one address, 101 A its contact
	* one. Rule 14 A: its rows are locked in the delete's transaction, so of
	* two deletes of an account's last two addresses, the one committing
	* second is refused.
	*
	* @throws InvalidPayloadError naming the account's last or contact address
	*/
	async validateKeysToDelete(keys, { bypassEmitAction }, trx) {
		const accountRows = await trx.select("id", "user", "contact", "address").from(EMAILS_COLLECTION).whereIn("user", trx.select("user").from(EMAILS_COLLECTION).whereIn("id", keys)).forUpdate();
		const deletedIds = keys.map((key) => String(key).toLowerCase());
		await refuseStaleReauthentication(trx, this.accountability, accountRows.filter((accountRow) => deletedIds.includes(accountRow.id)).map(({ user }) => user));
		const lastRow = accountRows.find((accountRow) => {
			return deletedIds.includes(accountRow.id) && accountRows.every((keptRow) => {
				return keptRow.user !== accountRow.user || deletedIds.includes(keptRow.id);
			});
		});
		if (lastRow !== void 0) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(lastRow.id)} is the account's last address` });
		const deletedContactRow = accountRows.find((accountRow) => {
			return accountRow.contact && deletedIds.includes(accountRow.id);
		});
		if (deletedContactRow !== void 0) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(deletedContactRow.id)} is the account's contact address: flag another one contact first` });
		await systemIdentitiesService({
			knex: trx,
			schema: this.schema
		}).deleteByQuery({
			filter: { email: { _in: deletedIds } },
			limit: -1
		}, {
			bypassLimits: true,
			bypassEmitAction
		});
		await recordAuthEvents({
			knex: trx,
			schema: this.schema,
			requester: this.requester,
			bypassEmitAction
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
* own endpoints, checked there, writes no revision. `requester` is who asked,
* for the auth events.
*/
function systemEmailsService(context) {
	return new UserEmailsService({
		knex: context.knex,
		schema: context.schema,
		accountability: null,
		...context.requester !== void 0 && { requester: context.requester }
	});
}

//#endregion
export { AddressVerifiedOnOtherAccountError, AddressVerifiedOnThisAccountError, DOUBLY_FLAGGED_REASON, EMAIL_WRITE_FLOWS_REASON, UNFLAGGED_ACCOUNT_REASON, UserEmailsService, createAddressVerifiedError, refuseContactUnflag, refuseDoublyFlaggedContact, refuseInvalidEmails, refuseNonBooleanContact, refuseUnpatchableEmailKeys, refuseVerificationKeys, systemEmailsService };