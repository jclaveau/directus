import { chunk, isNil, isPlainObject } from "../utils/lodash-es-used.js";
import { EMAILS_COLLECTION } from "../auth/utils/stored-user-emails.js";
import { isValidUuid } from "../utils/is-valid-uuid.js";
import { readRelationKey } from "../utils/nested-row-changes.js";
import { refuseContactUnflag } from "./user-emails.js";
import { AddressRowsImport } from "./address-rows-import.js";
import { getRelation } from "@directus/utils";

//#region src/services/nested-address-rows-import.ts
const UNFLAGGED_READ_CHUNK_SIZE = 1e4;
/**
* 334 B, 319 A for the address rows nested in the imported ones, at any depth:
* `[{ id: 'ada', emails: [{ id: 'home', contact: false }] }]` is refused, unless
* a later row of the file flags an address of `ada`
*/
var NestedAddressRowsImport = class extends AddressRowsImport {
	/** By id and by lower-case address, a row may send either alone */
	sentAddresses = /* @__PURE__ */ new Map();
	async upsertOne(importedRow, opts) {
		const addressLists = this.listAddresses(this.service.collection, importedRow);
		for (const { accountKey, addressRows } of addressLists) {
			addressRows.forEach((addressRow) => this.noteAddress(addressRow));
			const flaggedRow = addressRows.find(({ contact }) => contact === true);
			if (flaggedRow === void 0) {
				for (const addressRow of addressRows) if (addressRow["contact"] === false && !isNil(addressRow["id"])) delete addressRow["contact"];
			} else if (accountKey !== void 0 && await this.readStoredRow(flaggedRow["id"]) === void 0) await this.unflagContact(accountKey, opts);
		}
		return await this.service.upsertOne(importedRow, opts);
	}
	async refuseUnreplacedContacts() {
		const unflaggedNames = [...this.sentAddresses.entries()].filter(([, { isUnflagged }]) => isUnflagged).map(([addressName]) => addressName);
		for (const nameChunk of chunk(unflaggedNames, UNFLAGGED_READ_CHUNK_SIZE)) {
			const contactRows = await this.service.knex.select("id", "user", "contact").from(EMAILS_COLLECTION).where("contact", true).where((nameQuery) => {
				nameQuery.whereIn("id", nameChunk.filter(isValidUuid)).orWhereRaw(`LOWER(??) IN (${nameChunk.map(() => "?")})`, ["address", ...nameChunk]);
			});
			refuseContactUnflag(contactRows, contactRows.map(({ id }) => {
				return {
					id,
					contact: false
				};
			}));
		}
	}
	noteAddress({ id, address, contact }) {
		if (typeof contact !== "boolean") return;
		const addressNames = [id, address].filter((addressName) => !isNil(addressName)).map((addressName) => String(addressName).toLowerCase());
		const sentAddress = addressNames.map((addressName) => this.sentAddresses.get(addressName)).find((knownAddress) => knownAddress !== void 0) ?? { isUnflagged: false };
		sentAddress.isUnflagged = !contact;
		for (const addressName of addressNames) this.sentAddresses.set(addressName, sentAddress);
	}
	/** The address rows `itemRow` nests, themselves and not copies */
	listAddresses(collection, itemRow) {
		return Object.entries(itemRow).flatMap(([fieldName, nestedValue]) => {
			const nestedRelation = nestedValue !== null && typeof nestedValue === "object" ? getRelation(this.service.schema.relations, collection, fieldName) : void 0;
			if (!nestedRelation) return [];
			const listsRows = nestedRelation.related_collection === collection && nestedRelation.meta?.one_field === fieldName;
			const nestedCollection = listsRows ? nestedRelation.collection : nestedRelation.related_collection ?? itemRow[nestedRelation.meta?.one_collection_field ?? ""];
			const nestedRows = (listsRows && !Array.isArray(nestedValue) ? [nestedValue["create"], nestedValue["update"]].flat() : [nestedValue].flat()).filter(isPlainObject);
			const addressLists = nestedRows.flatMap((nestedRow) => {
				return this.listAddresses(nestedCollection, nestedRow);
			});
			if (nestedCollection !== EMAILS_COLLECTION) return addressLists;
			return [{
				accountKey: listsRows ? itemRow["id"] : readRelationKey(nestedRows[0]?.["user"]),
				addressRows: nestedRows
			}, ...addressLists];
		});
	}
};

//#endregion
export { NestedAddressRowsImport };