import { createFieldsForbiddenError } from "../permissions/modules/process-ast/utils/validate-path/create-error.js";
import { findPrimaryEmail, findPrimaryIdentifier } from "@directus/utils";

//#region src/utils/primary-identity-fields.ts
/** The fields of directus_users computed from its emails and identities */
const PRIMARY_IDENTITY_FIELDS = ["primary_email", "primary_identifier"];
const EMAIL_ROWS_KEY = "__primary_email_rows";
const IDENTITY_ROWS_KEY = "__primary_identity_rows";
const COMPUTED_SOURCES = [{
	aliasField: "emails",
	fieldKey: EMAIL_ROWS_KEY,
	rowFields: [
		"id",
		"address",
		"primary",
		"date_created"
	],
	neededFields: [
		"address",
		"primary",
		"date_created"
	],
	computedFields: ["primary_email", "primary_identifier"]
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
function isPrimaryIdentityField(fieldName) {
	return PRIMARY_IDENTITY_FIELDS.includes(fieldName);
}
/**
* Fills each computed field asked among `children` from the rows of
* `COMPUTED_SOURCES`, then drops the rows. Rows the reader may
* not read are absent, so a user without any readable row gets null.
*/
function fillPrimaryIdentityFields(children, items) {
	const computedChildren = children.filter((child) => {
		return child.type === "field" && child.name !== void 0 && isPrimaryIdentityField(child.name);
	});
	if (computedChildren.length === 0 || items === null) return;
	const itemList = Array.isArray(items) ? items : [items];
	for (const item of itemList) {
		const emailRows = item[EMAIL_ROWS_KEY] ?? [];
		const identityRows = item[IDENTITY_ROWS_KEY] ?? [];
		for (const child of computedChildren) item[child.fieldKey] = child.name === "primary_email" ? findPrimaryEmail(emailRows) : findPrimaryIdentifier(emailRows, identityRows);
		delete item[EMAIL_ROWS_KEY];
		delete item[IDENTITY_ROWS_KEY];
	}
}

//#endregion
export { COMPUTED_SOURCES, PRIMARY_IDENTITY_FIELDS, fillPrimaryIdentityFields, isComputedSourceKey, isPrimaryIdentityField, refuseUnreadableComputedFields };