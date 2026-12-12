//#region src/auth/utils/user-emails.ts
const EMAILS_COLLECTION = "directus_user_emails";
/**
* The row of that address, case aside: the unique index on `lower(address)`
* holds at most one.
*/
async function fetchEmailByAddress(knex, address) {
	return await knex.select("*").from(EMAILS_COLLECTION).whereRaw("LOWER(??) = LOWER(?)", ["address", address]).first();
}

//#endregion
export { EMAILS_COLLECTION, fetchEmailByAddress };