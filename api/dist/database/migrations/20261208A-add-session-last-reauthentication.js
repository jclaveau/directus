//#region src/database/migrations/20261208A-add-session-last-reauthentication.ts
/**
* 156 A: when the session last proved its user again, by its password or a
* fresh SSO login; null until then. An own account's sensitive write needs it
* younger than `REAUTHENTICATION_TTL`.
*/
async function up(knex) {
	await knex.schema.alterTable("directus_sessions", (table) => {
		table.timestamp("last_reauthentication").nullable();
	});
}
async function down(knex) {
	await knex.schema.alterTable("directus_sessions", (table) => {
		table.dropColumn("last_reauthentication");
	});
}

//#endregion
export { down, up };