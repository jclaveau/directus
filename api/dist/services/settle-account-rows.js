import { isEmpty, isNil, isPlainObject, omit } from "../utils/lodash-es-used.js";
import { IDENTITIES_COLLECTION } from "../auth/utils/stored-user-identities.js";
import { COMPUTED_USER_FIELDS } from "../utils/computed-user-fields.js";
import { EMAILS_COLLECTION } from "../auth/utils/stored-user-emails.js";
import { isValidUuid } from "../utils/is-valid-uuid.js";
import { refuseMaskedSecrets } from "../utils/masked-secrets.js";
import { isSameKey, isSameValue, pickChangedValues, readRelationKey, readSentRows } from "../utils/nested-row-changes.js";
import { refuseDoublyFlaggedContact } from "./user-emails.js";
import { ForbiddenError, InvalidPayloadError } from "@directus/errors";
import { findContactEmail, findPrimaryIdentifier } from "@directus/utils";
import { randomUUID } from "node:crypto";

//#region src/services/settle-account-rows.ts
/** Secrets an export holds null for an account without them */
const NULLABLE_SECRET_FIELDS = ["password", "tfa_secret"];
/**
* `emails[].identities` as identity rows naming their address, so each is
* written once wherever the payload lists it. An address without an id is
* given one for them to name.
*/
function hoistNestedIdentities(sentEmails) {
	const hoistedIdentities = [];
	/** The identity ids each address lists, its full set */
	const listedIdentities = [];
	return {
		addressRows: sentEmails.map((sentEmail) => {
			const { identities,...addressRow } = sentEmail.row;
			const nestedRows = Array.isArray(identities) ? readSentRows(identities) : null;
			if (nestedRows === null) return sentEmail;
			const addressId = addressRow["id"] ?? randomUUID();
			for (const { row, mustExist } of nestedRows) {
				const namedAddress = readRelationKey(row["email"]);
				if (!isNil(row["email"]) && !isSameKey(namedAddress, addressId)) throw new InvalidPayloadError({ reason: `The "email" of a nested identity is the address holding it, not ${JSON.stringify(row["email"])}` });
				hoistedIdentities.push({
					row: {
						...row,
						email: addressId
					},
					mustExist
				});
			}
			listedIdentities.push({
				addressId,
				identityIds: nestedRows.map(({ row }) => row["id"])
			});
			return {
				...sentEmail,
				row: {
					...addressRow,
					id: addressId
				}
			};
		}),
		hoistedIdentities,
		listedIdentities
	};
}
function isSameIdentity(leftRow, rightRow) {
	if (!isNil(leftRow["id"]) && !isNil(rightRow["id"])) return isSameKey(leftRow["id"], rightRow["id"]);
	const leftValue = leftRow["value"] ?? leftRow["email"];
	return !isNil(leftRow["kind"]) && !isNil(leftValue) && leftRow["kind"] === rightRow["kind"] && leftValue === (rightRow["value"] ?? rightRow["email"]);
}
/** An identity sent under its address and under the account is one row */
function mergeSentIdentities(schema, sentIdentities) {
	const { fields } = schema.collections[IDENTITIES_COLLECTION];
	const mergedRows = [];
	for (const sentIdentity of sentIdentities) {
		const mergedRow = mergedRows.find(({ row }) => {
			return isSameIdentity(row, sentIdentity.row);
		});
		if (mergedRow === void 0) {
			mergedRows.push({ ...sentIdentity });
			continue;
		}
		const conflictingKey = Object.keys(sentIdentity.row).find((fieldName) => {
			return fieldName in mergedRow.row && !isSameValue(fields[fieldName], mergedRow.row[fieldName], sentIdentity.row[fieldName]);
		});
		if (conflictingKey !== void 0) {
			const identityName = sentIdentity.row["id"] ?? sentIdentity.row["value"];
			throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(identityName)} is sent twice with two ${JSON.stringify(conflictingKey)} values` });
		}
		mergedRow.row = {
			...sentIdentity.row,
			...mergedRow.row
		};
		mergedRow.mustExist &&= sentIdentity.mustExist;
	}
	return mergedRows;
}
/** The rows the payload names, whoever holds them, and the account's own */
async function readStoredRows(knex, collection, sentRows, account) {
	const namedIds = sentRows.map(({ row }) => String(row["id"]).toLowerCase()).filter(isValidUuid);
	if (namedIds.length === 0 && account.isNew) return [];
	const storedQuery = knex.select("*").from(collection).whereIn("id", namedIds);
	if (!account.isNew) storedQuery.orWhere("user", account.key);
	return await storedQuery;
}
/**
* A row stored nowhere is created, one the account holds is updated by what
* changed, one of another account is refused (28 A).
*/
async function settleSentRows({ knex, schema }, collection, rowName, nestedPayload, sentRows, account) {
	const { fields } = schema.collections[collection];
	const storedRows = await readStoredRows(knex, collection, sentRows, account);
	const ownRows = storedRows.filter((storedRow) => {
		return !account.isNew && isSameKey(storedRow["user"], account.key);
	});
	const createdItems = [];
	const updatedItems = [];
	for (const { row, mustExist } of sentRows) {
		const hasRowId = (storedRow) => {
			return isSameKey(storedRow["id"], row["id"]);
		};
		const ownRow = ownRows.find(hasRowId);
		if (ownRow !== void 0) {
			const changedValues = pickChangedValues(schema, collection, ownRow, row);
			if (!isEmpty(changedValues)) updatedItems.push({
				id: row["id"],
				...changedValues
			});
			continue;
		}
		if (mustExist || storedRows.some(hasRowId)) throw new ForbiddenError({ reason: `The ${rowName} ${JSON.stringify(row["id"])} isn't one of the account's` });
		const { user,...createdRow } = row;
		if (!isNil(user) && !isSameValue(fields["user"], account.key, user)) throw new InvalidPayloadError({ reason: `The "user" of a nested ${rowName} is the account holding it, not ${JSON.stringify(user)}` });
		createdItems.push(createdRow);
	}
	return {
		ownRows,
		created: createdItems,
		updated: updatedItems,
		removedIds: Array.isArray(nestedPayload) ? ownRows.filter((ownRow) => {
			return !sentRows.some(({ row }) => isSameKey(row["id"], ownRow["id"]));
		}).map((ownRow) => ownRow["id"]) : nestedPayload?.["delete"] ?? []
	};
}
/**
* An address listing its identities leaves none out: that one would prove no
* address, which no write does, unless the same payload removes it.
*/
function refuseUnlinkedIdentities(listedIdentities, { ownRows, removedIds }) {
	if (listedIdentities.some(({ addressId, identityIds }) => {
		return ownRows.some((ownRow) => {
			return isSameKey(ownRow["email"], addressId) && ![...identityIds, ...removedIds].some((keptOrRemovedId) => {
				return isSameKey(keptOrRemovedId, ownRow["id"]);
			});
		});
	})) throw new InvalidPayloadError({ reason: "You can't change the \"email\" value manually" });
}
/** 304 A: an address takes its identities with it, the payload keeps none */
function refuseIdentitiesOfRemovedAddresses(identityRows, storedIdentities, removedAddressIds) {
	for (const { row } of identityRows) {
		const storedIdentity = storedIdentities.find((storedRow) => {
			return isSameKey(storedRow["id"], row["id"]);
		});
		const addressId = readRelationKey(row["email"] ?? storedIdentity?.["email"]);
		if (removedAddressIds.some((removedId) => isSameKey(removedId, addressId))) {
			const identityName = row["id"] ?? row["value"] ?? row["kind"];
			throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(identityName)} points at the address ${JSON.stringify(addressId)}, which the payload removes` });
		}
	}
}
function toAlterations(nestedPayload, { created, updated, removedIds }) {
	return {
		...isPlainObject(nestedPayload) ? omit(nestedPayload, [
			"create",
			"update",
			"delete"
		]) : {},
		...created.length > 0 && { create: created },
		...updated.length > 0 && { update: updated },
		...removedIds.length > 0 && { delete: removedIds }
	};
}
/** The account's rows once the payload is written */
function listWrittenRows({ ownRows, created, updated, removedIds }) {
	const flagsContact = [...created, ...updated].some(({ contact }) => contact === true);
	return [...ownRows.filter((ownRow) => {
		return !removedIds.some((removedId) => isSameKey(removedId, ownRow["id"]));
	}).map((ownRow) => {
		return {
			...ownRow,
			...flagsContact && { contact: false },
			...updated.find(({ id }) => isSameKey(id, ownRow["id"]))
		};
	}), ...created.map((createdRow) => {
		return {
			date_created: /* @__PURE__ */ new Date(),
			...createdRow
		};
	})];
}
/**
* 247 C: an admin sends the rows an export holds, with their ids and columns.
* What is stored as sent leaves the payload, so importing an export again
* writes nothing; what changes a value stays, for the rules of a users write
* to refuse or write it. A payload naming no row is returned as it is.
*
* `{ emails: [{ id: 'stored', address: 'same@x.io', identities: ['stored'] }] }`
* → `{}`
*
* @throws ForbiddenError naming a row of another account, or one to update
* that is stored nowhere
* @throws InvalidPayloadError on rows contradicting each other, or a masked
* secret
*/
async function settleAccountRows(context, data, account) {
	const sentEmails = readSentRows(data["emails"]);
	const sentIdentities = readSentRows(data["identities"]);
	if (sentEmails === null || sentIdentities === null) return data;
	if (!account.isNew && !isValidUuid(String(account.key))) return data;
	const settledData = { ...data };
	const sentSecrets = NULLABLE_SECRET_FIELDS.filter((secretField) => {
		return secretField === "tfa_secret" ? secretField in data : data[secretField] === null;
	});
	if (!account.isNew && sentSecrets.length > 0) {
		const storedAccount = await context.knex.select(...NULLABLE_SECRET_FIELDS).from("directus_users").where("id", account.key).first();
		for (const secretField of sentSecrets) if (storedAccount?.[secretField] === data[secretField]) delete settledData[secretField];
	}
	const computedFields = COMPUTED_USER_FIELDS.filter((fieldName) => fieldName in data);
	if (![...sentEmails, ...sentIdentities].some(({ row }) => {
		return [
			"id",
			"user",
			"email",
			"identities"
		].some((fieldName) => fieldName in row);
	}) && computedFields.length === 0) return settledData;
	refuseDoublyFlaggedContact(sentEmails.map(({ row }) => row));
	const { addressRows, hoistedIdentities, listedIdentities } = hoistNestedIdentities(sentEmails);
	const identityRows = mergeSentIdentities(context.schema, [...hoistedIdentities, ...sentIdentities]);
	refuseMaskedSecrets(identityRows.map(({ row }) => row), ["auth_data"]);
	const settledEmails = await settleSentRows(context, EMAILS_COLLECTION, "address", data["emails"], addressRows, account);
	const settledIdentities = await settleSentRows(context, IDENTITIES_COLLECTION, "identity", data["identities"], identityRows, account);
	refuseUnlinkedIdentities(listedIdentities, settledIdentities);
	refuseIdentitiesOfRemovedAddresses(identityRows, settledIdentities.ownRows, settledEmails.removedIds);
	for (const [nestedAlias, settledRows] of [["emails", settledEmails], ["identities", settledIdentities]]) {
		const nestedAlterations = toAlterations(data[nestedAlias], settledRows);
		if (isEmpty(nestedAlterations)) delete settledData[nestedAlias];
		else settledData[nestedAlias] = nestedAlterations;
	}
	const writtenEmails = listWrittenRows(settledEmails);
	const computedValues = {
		contact_email: findContactEmail(writtenEmails),
		primary_identifier: findPrimaryIdentifier(writtenEmails, listWrittenRows(settledIdentities))
	};
	for (const computedField of computedFields) if (computedValues[computedField] === (data[computedField] ?? null)) delete settledData[computedField];
	return settledData;
}

//#endregion
export { settleAccountRows };