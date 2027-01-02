import { IDENTITIES_COLLECTION } from "./stored-user-identities.js";

//#region src/auth/utils/stored-user-emails.ts
const EMAILS_COLLECTION = "directus_user_emails";
function selectEmailByAddress(knex, address) {
	return knex.select("*").from(EMAILS_COLLECTION).whereRaw("LOWER(??) = LOWER(?)", ["address", address]).first();
}
/**
* The row of that address, case aside: the unique index on `lower(address)`
* holds at most one.
*/
async function fetchEmailByAddress(knex, address) {
	return await selectEmailByAddress(knex, address);
}
/** The account's contact address: its one row flagged `contact` (101 A) */
async function fetchContactEmail(knex, userId) {
	return await knex.select("*").from(EMAILS_COLLECTION).where({
		user: userId,
		contact: true
	}).first();
}
/**
* The row of that address, locked until the transaction ends: an identity
* proving the address meanwhile waits, so what `isAddressProven` answers next
* stays true.
* TODO(#610): SQLite ignores FOR UPDATE
*/
async function lockEmailByAddress(trx, address) {
	return await selectEmailByAddress(trx, address).forUpdate();
}
/**
* An address is verified while an identity points at it: the SSO login or
* the mailed link that proved it. A subquery of the identities proving the
* address row the outer query reads.
*/
function selectAddressProofs(knex) {
	return knex.select(1).from(IDENTITIES_COLLECTION).where(`${IDENTITIES_COLLECTION}.email`, knex.ref(`${EMAILS_COLLECTION}.id`));
}
/** Whether an identity proves that address */
async function isAddressProven(knex, addressId) {
	return await knex.select("id").from(IDENTITIES_COLLECTION).where("email", addressId).first() !== void 0;
}

//#endregion
export { EMAILS_COLLECTION, fetchContactEmail, fetchEmailByAddress, isAddressProven, lockEmailByAddress, selectAddressProofs };