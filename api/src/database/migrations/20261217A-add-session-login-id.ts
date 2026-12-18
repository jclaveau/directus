import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';

/**
 * 6 A: the login a session comes from, kept by every session its refreshes
 * open, so a proof made on one of them holds for the others. Each open
 * session gets a login of its own.
 */
export async function up(knex: Knex): Promise<void> {
	await knex.schema.alterTable('directus_sessions', (table) => {
		table.uuid('login_id').nullable();
	});

	const storedSessions: { token: string }[] = await knex
		.select('token')
		.from('directus_sessions');

	for (const { token } of storedSessions) {
		await knex('directus_sessions')
			.update({ login_id: randomUUID() })
			.where('token', token);
	}
}

export async function down(knex: Knex): Promise<void> {
	await knex.schema.alterTable('directus_sessions', (table) => {
		table.dropColumn('login_id');
	});
}
