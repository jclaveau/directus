import { randomUUID } from "node:crypto";

//#region src/database/migrations/20261217A-add-session-login-id.ts
/**
* 6 A: the login a session comes from, kept by every session its refreshes
* open, so a proof made on one of them holds for the others. Each open
* session gets a login of its own.
*/
async function up(knex) {
	await knex.schema.alterTable("directus_sessions", (table) => {
		table.uuid("login_id").nullable();
	});
	const storedSessions = await knex.select("token").from("directus_sessions");
	for (const { token } of storedSessions) await knex("directus_sessions").update({ login_id: randomUUID() }).where("token", token);
}
async function down(knex) {
	await knex.schema.alterTable("directus_sessions", (table) => {
		table.dropColumn("login_id");
	});
}

//#endregion
export { down, up };