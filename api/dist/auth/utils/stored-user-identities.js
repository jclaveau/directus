import { MAIL_LINK_IDENTITY_KIND } from "@directus/utils";

//#region src/auth/utils/stored-user-identities.ts
const IDENTITIES_COLLECTION = "directus_user_identities";
const EMAIL_IDENTITY_KIND = "email";
/**
* The identity of that kind and value, case aside: the unique index on
* `(kind, lower(value))` holds at most one.
*/
async function fetchIdentityByKindValue(knex, identityKind, identityValue) {
	return await knex.select("*").from(IDENTITIES_COLLECTION).where("kind", identityKind).andWhereRaw("LOWER(??) = LOWER(?)", ["value", identityValue]).first();
}
async function fetchIdentityById(knex, identityId) {
	return await knex.select("*").from(IDENTITIES_COLLECTION).where("id", identityId).first();
}

//#endregion
export { EMAIL_IDENTITY_KIND, IDENTITIES_COLLECTION, MAIL_LINK_IDENTITY_KIND, fetchIdentityById, fetchIdentityByKindValue };