import { IDENTITIES_COLLECTION } from "../auth/utils/user-identities.js";

//#region src/utils/identity-email-search.ts
const USERS_COLLECTION = "directus_users";
/** The o2m alias of directus_users holding its identities */
const IDENTITIES_ALIAS_FIELD = "identities";
/**
* 113 A: the filter a users search adds to match the `email` of their
* identities, only in the identity rows `permissions` lets the reader read the
* email of; null when the collection holds no identities or the reader may
* read the email of none.
*/
function identityEmailSearchFilter(collection, searchText, permissions) {
	if (collection !== USERS_COLLECTION) return null;
	const emailCondition = { email: { _icontains: searchText } };
	if (permissions.length === 0) return { [IDENTITIES_ALIAS_FIELD]: { _some: emailCondition } };
	const emailRules = permissions.filter((permission) => {
		return permission.collection === IDENTITIES_COLLECTION && grantsField(permission.fields, "email");
	}).map((permission) => permission.permissions ?? {});
	if (emailRules.length === 0) return null;
	if (emailRules.some((emailRule) => {
		return Object.keys(emailRule).length === 0;
	})) return { [IDENTITIES_ALIAS_FIELD]: { _some: emailCondition } };
	return { [IDENTITIES_ALIAS_FIELD]: { _some: { _and: [emailCondition, { _or: emailRules }] } } };
}
function grantsField(grantedFields, fieldName) {
	return grantedFields?.includes("*") === true || grantedFields?.includes(fieldName) === true;
}

//#endregion
export { IDENTITIES_ALIAS_FIELD, identityEmailSearchFilter };