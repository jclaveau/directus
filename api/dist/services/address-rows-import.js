import { chunk, omit } from "../utils/lodash-es-used.js";
import { EMAILS_COLLECTION } from "../auth/utils/stored-user-emails.js";
import { isValidUuid } from "../utils/is-valid-uuid.js";
import { isSameKey, readRelationKey } from "../utils/nested-row-changes.js";
import { DOUBLY_FLAGGED_REASON, refuseContactUnflag, systemEmailsService } from "./user-emails.js";
import { InvalidPayloadError } from "@directus/errors";

//#region src/services/address-rows-import.ts
const UNFLAGGED_READ_CHUNK_SIZE = 1e4;
/**
* 319 A: the address rows of one imported file, in any order. The row flagged
* `contact` takes the flag from the account's other address, which
* `UserEmailsService` refuses to any other create.
*
* `[{ id: 'home', contact: false }, { id: 'work', contact: true }]` on an empty
* account → `home` flagged as its first address, then `work` alone
*/
var AddressRowsImport = class {
	/** The address the file flags for each account */
	flaggedKeys = /* @__PURE__ */ new Map();
	/**
	* The new and the contact addresses the file last says `contact: false` of:
	* none is left contact once the file is read (334 B)
	*/
	unflaggedKeys = /* @__PURE__ */ new Set();
	constructor(service) {
		this.service = service;
	}
	async upsertOne(addressRow, opts) {
		const storedRow = await this.readStoredRow(addressRow["id"]);
		if (addressRow["contact"] === false && (storedRow === void 0 || storedRow.contact)) {
			const unflaggedKey = await this.service.upsertOne(storedRow ? omit(addressRow, "contact") : addressRow, opts);
			this.unflaggedKeys.add(unflaggedKey);
			return unflaggedKey;
		}
		const accountKey = (storedRow?.user ?? readRelationKey(addressRow["user"]))?.toLowerCase();
		if (addressRow["contact"] !== true || accountKey === void 0) return await this.service.upsertOne(addressRow, opts);
		const flaggedKey = this.flaggedKeys.get(accountKey);
		if (flaggedKey !== void 0 && !isSameKey(flaggedKey, addressRow["id"])) throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		if (storedRow === void 0) await this.unflagContact(accountKey, opts);
		const writtenKey = await this.service.upsertOne(addressRow, opts);
		this.flaggedKeys.set(accountKey, writtenKey);
		this.unflaggedKeys.delete(writtenKey);
		return writtenKey;
	}
	/**
	* Once every row is written.
	*
	* @throws InvalidPayloadError naming a contact address the file unflags for
	* no other one (101 A, 334 B)
	*/
	async refuseUnreplacedContacts() {
		const keyChunks = chunk([...this.unflaggedKeys], UNFLAGGED_READ_CHUNK_SIZE);
		for (const keyChunk of keyChunks) {
			const storedRows = await this.service.knex.select("id", "user", "contact").from(EMAILS_COLLECTION).whereIn("id", keyChunk);
			refuseContactUnflag(storedRows, storedRows.map(({ id }) => {
				return {
					id,
					contact: false
				};
			}));
		}
	}
	async readStoredRow(addressId) {
		if (!isValidUuid(String(addressId))) return;
		return await this.service.knex.select("id", "user", "contact").from(EMAILS_COLLECTION).where("id", String(addressId)).first();
	}
	async unflagContact(accountKey, { bypassEmitAction }) {
		if (!isValidUuid(accountKey)) return;
		const contactRows = await this.service.knex.select("id").from(EMAILS_COLLECTION).where({
			user: accountKey,
			contact: true
		});
		if (contactRows.length === 0) return;
		await systemEmailsService({
			knex: this.service.knex,
			schema: this.service.schema
		}).updateMany(contactRows.map(({ id }) => id), { contact: false }, { bypassEmitAction });
	}
};

//#endregion
export { AddressRowsImport };