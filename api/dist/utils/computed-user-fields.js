import { createFieldsForbiddenError } from "../permissions/modules/process-ast/utils/validate-path/create-error.js";
import { InvalidQueryError } from "@directus/errors";
import { findContactEmail, findPrimaryIdentifier } from "@directus/utils";

//#region src/utils/computed-user-fields.ts
/** The fields of directus_users computed from its emails and identities */
const COMPUTED_USER_FIELDS = ["contact_email", "primary_identifier"];
const EMAIL_ROWS_KEY = "__computed_contact_email_rows";
const IDENTITY_ROWS_KEY = "__computed_primary_identity_rows";
const COMPUTED_SOURCES = [{
	aliasField: "emails",
	fieldKey: EMAIL_ROWS_KEY,
	rowFields: [
		"id",
		"address",
		"contact",
		"date_created"
	],
	neededFields: [
		"address",
		"contact",
		"date_created"
	],
	computedFields: ["contact_email", "primary_identifier"]
}, {
	aliasField: "identities",
	fieldKey: IDENTITY_ROWS_KEY,
	rowFields: [
		"id",
		"kind",
		"value",
		"date_created"
	],
	neededFields: [
		"kind",
		"value",
		"date_created"
	],
	computedFields: ["primary_identifier"]
}];
function isComputedSourceKey(fieldKey) {
	return COMPUTED_SOURCES.some((source) => source.fieldKey === fieldKey);
}
/**
* 110 B: refuses each of `askedFields` computed from a column of `source` out
* of `readableRowFields`, or from rows when they are unreadable (null), as a
* field the reader may not read: never a silent null.
*/
function refuseUnreadableComputedFields(askedFields, source, readableRowFields, queryPath) {
	const readsSource = readableRowFields !== null && source.neededFields.every((neededField) => {
		return readableRowFields.includes(neededField);
	});
	const forbiddenFields = askedFields.filter((askedField) => {
		return !readsSource && source.computedFields.includes(askedField);
	});
	if (forbiddenFields.length > 0) throw createFieldsForbiddenError(queryPath.join("."), "directus_users", forbiddenFields);
}
function isComputedUserField(fieldName) {
	return COMPUTED_USER_FIELDS.includes(fieldName);
}
/**
* The fields computed from a user's identities are filled after the read, so
* no SQL clause can name them
*
* @throws InvalidQueryError naming the field
*/
function refuseComputedUserField(collection, fieldName) {
	if (collection !== "directus_users" || !isComputedUserField(fieldName)) return;
	throw new InvalidQueryError({ reason: `${JSON.stringify(fieldName)} of ${JSON.stringify(collection)} is computed after the read, so it can't be filtered, sorted, grouped or aggregated` });
}
/**
* Fills each computed field asked among `children` from the rows of
* `COMPUTED_SOURCES`, then drops the rows. Rows the reader may
* not read are absent, so a user without any readable row gets null.
*/
function fillComputedUserFields(children, items) {
	const computedChildren = children.filter((child) => {
		return child.type === "field" && child.name !== void 0 && isComputedUserField(child.name);
	});
	if (computedChildren.length === 0 || items === null) return;
	const itemList = Array.isArray(items) ? items : [items];
	for (const userItem of itemList) {
		const emailRows = userItem[EMAIL_ROWS_KEY] ?? [];
		const identityRows = userItem[IDENTITY_ROWS_KEY] ?? [];
		for (const computedChild of computedChildren) userItem[computedChild.fieldKey] = computedChild.name === "contact_email" ? findContactEmail(emailRows) : findPrimaryIdentifier(emailRows, identityRows);
		delete userItem[EMAIL_ROWS_KEY];
		delete userItem[IDENTITY_ROWS_KEY];
	}
}

//#endregion
export { COMPUTED_SOURCES, COMPUTED_USER_FIELDS, fillComputedUserFields, isComputedSourceKey, isComputedUserField, refuseComputedUserField, refuseUnreadableComputedFields };