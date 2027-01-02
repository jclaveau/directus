import { EMAILS_COLLECTION } from "../auth/utils/stored-user-emails.js";

//#region src/utils/user-address-search.ts
const USERS_COLLECTION = "directus_users";
/** The o2m alias of directus_users holding its addresses */
const EMAILS_ALIAS_FIELD = "emails";
/**
* 113 A: the filter a users search adds to match their addresses,
* only in the rows `permissions` lets the reader read the address of; null
* when the collection holds no addresses or the reader may read none.
*/
function userAddressSearchFilter(collection, searchText, permissions) {
	if (collection !== USERS_COLLECTION) return null;
	const addressCondition = { address: { _icontains: searchText } };
	if (permissions.length === 0) return { [EMAILS_ALIAS_FIELD]: { _some: addressCondition } };
	const addressRules = permissions.filter((permission) => {
		return permission.collection === EMAILS_COLLECTION && grantsField(permission.fields, "address");
	}).map((permission) => permission.permissions ?? {});
	if (addressRules.length === 0) return null;
	if (addressRules.some((addressRule) => {
		return Object.keys(addressRule).length === 0;
	})) return { [EMAILS_ALIAS_FIELD]: { _some: addressCondition } };
	return { [EMAILS_ALIAS_FIELD]: { _some: { _and: [addressCondition, { _or: addressRules }] } } };
}
function grantsField(grantedFields, fieldName) {
	return grantedFields?.includes("*") === true || grantedFields?.includes(fieldName) === true;
}

//#endregion
export { EMAILS_ALIAS_FIELD, userAddressSearchFilter };