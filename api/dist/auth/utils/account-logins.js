import { findProviderNameByKind } from "../auth-providers.js";
import { IDENTITIES_COLLECTION, MAIL_LINK_IDENTITY_KIND } from "./stored-user-identities.js";
import { EMAILS_COLLECTION } from "./stored-user-emails.js";
import { listPasswordProviderNames, toProviderLabel } from "./provider-labels.js";

//#region src/auth/utils/account-logins.ts
/**
* The names of the configured providers an account logs in with, the password
* one last: `['google', 'email']`.
*/
async function listAccountProviders(knex, userId) {
	const providerNames = (await fetchLoginIdentities(knex, userId)).map(({ kind }) => findProviderNameByKind(kind)).filter((providerName) => providerName !== void 0);
	const passwordProviderNames = (await knex.select("password").from("directus_users").where("id", userId).first())?.password ? listPasswordProviderNames().slice(0, 1) : [];
	return [...new Set([...providerNames, ...passwordProviderNames])];
}
/**
* 327 B: what opens an account besides its contact address and its password:
* `[{ address: 'old@x.io' }, { provider: 'Google', address: 'vic@x.io' }]`.
* Readable in the browser: no identity value.
*/
async function listOtherLogins(knex, userId) {
	const addressRows = await knex.select("id", "address", "contact").from(EMAILS_COLLECTION).where("user", userId).orderBy("address");
	const identityRows = await fetchLoginIdentities(knex, userId);
	const passwordProviderNames = listPasswordProviderNames();
	const ssoLogins = identityRows.flatMap(({ kind, email }) => {
		const providerName = findProviderNameByKind(kind);
		if (providerName === void 0 || passwordProviderNames.includes(providerName)) return [];
		const matchedAddress = addressRows.find(({ id }) => id === email)?.address;
		return [{
			provider: toProviderLabel(providerName),
			...matchedAddress !== void 0 && { address: matchedAddress }
		}];
	});
	return [...addressRows.filter(({ contact }) => !contact).map(({ address }) => ({ address })), ...ssoLogins];
}
/** f: a mail-link identity logs in to nothing */
async function fetchLoginIdentities(knex, userId) {
	return await knex.select("kind", "email").from(IDENTITIES_COLLECTION).where("user", userId).whereNot("kind", MAIL_LINK_IDENTITY_KIND).orderBy([{
		column: "date_created",
		order: "asc"
	}, {
		column: "id",
		order: "asc"
	}]);
}

//#endregion
export { listAccountProviders, listOtherLogins };