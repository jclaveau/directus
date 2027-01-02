import type { Knex } from 'knex';

/**
 * 156 A: when the session last proved its user again, by its password or a
 * fresh SSO login; null until then. An own account's sensitive write needs it
 * younger than `REAUTHENTICATION_TTL`.
 */
export async function up(knex: Knex): Promise<void> {
	await knex.schema.alterTable('directus_sessions', (table) => {
		table.timestamp('last_reauthentication').nullable();
	});
}

export async function down(knex: Knex): Promise<void> {
	await knex.schema.alterTable('directus_sessions', (table) => {
		table.dropColumn('last_reauthentication');
	});
}
