import { createFieldsForbiddenError } from "../permissions/modules/process-ast/utils/validate-path/create-error.js";
import { findPrimaryEmail, findPrimaryIdentifier } from "@directus/utils";

//#region src/utils/primary-identity-fields.ts
/** The fields of directus_users computed from its identities, no column each */
const PRIMARY_IDENTITY_FIELDS = ["primary_email", "primary_identifier"];
/** The fieldKey of the identities read under the reader's permissions */
const PRIMARY_IDENTITY_ROWS_KEY = "__primary_identity_rows";
/** The identity columns the computed fields read */
const PRIMARY_IDENTITY_ROW_FIELDS = [
	"id",
	"kind",
	"value",
	"email",
	"primary",
	"date_created"
];
const neededRowFields = {
	primary_email: [
		"kind",
		"email",
		"primary",
		"date_created"
	],
	primary_identifier: [
		"kind",
		"value",
		"email",
		"primary",
		"date_created"
	]
};
const computeByField = {
	primary_email: findPrimaryEmail,
	primary_identifier: findPrimaryIdentifier
};
/**
* 110 B: refuses each of `askedFields` computed from an identity column out of
* `readableRowFields`, or from identities when they are unreadable (null), as
* a field the reader may not read: never a silent null.
*/
function refuseUnreadableComputedFields(askedFields, readableRowFields, queryPath) {
	const forbiddenFields = askedFields.filter((askedField) => {
		return !readableRowFields || neededRowFields[askedField].some((neededField) => {
			return !readableRowFields.includes(neededField);
		});
	});
	if (forbiddenFields.length > 0) throw createFieldsForbiddenError(queryPath.join("."), "directus_users", forbiddenFields);
}
function isPrimaryIdentityField(fieldName) {
	return PRIMARY_IDENTITY_FIELDS.includes(fieldName);
}
/**
* Fills each computed field asked among `children` from the identity rows read
* under `PRIMARY_IDENTITY_ROWS_KEY`, then drops the rows. Rows the reader may
* not read are absent, so a user without any readable row gets null.
*/
function fillPrimaryIdentityFields(children, items) {
	const computedChildren = children.filter((child) => {
		return child.type === "field" && child.name !== void 0 && isPrimaryIdentityField(child.name);
	});
	if (computedChildren.length === 0 || items === null) return;
	const itemList = Array.isArray(items) ? items : [items];
	for (const item of itemList) {
		const identityRows = Array.isArray(item[PRIMARY_IDENTITY_ROWS_KEY]) ? item[PRIMARY_IDENTITY_ROWS_KEY] : [];
		for (const child of computedChildren) item[child.fieldKey] = computeByField[child.name](identityRows);
		delete item[PRIMARY_IDENTITY_ROWS_KEY];
	}
}

//#endregion
export { PRIMARY_IDENTITY_FIELDS, PRIMARY_IDENTITY_ROWS_KEY, PRIMARY_IDENTITY_ROW_FIELDS, fillPrimaryIdentityFields, isPrimaryIdentityField, refuseUnreadableComputedFields };