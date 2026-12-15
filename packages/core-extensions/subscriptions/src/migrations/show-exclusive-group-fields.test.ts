import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { showExclusiveGroupFields } from './show-exclusive-group-fields.js';

describe('showExclusiveGroupFields', () => {
	test('adds both group fields, then deletes them', async () => {
		const database = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('directus_fields', (table) => {
			table.increments('id');
			table.string('collection');
			table.string('field');
			table.string('interface');
			table.boolean('required');
			table.string('note');
			table.boolean('readonly');
			table.boolean('hidden');
		});

		await showExclusiveGroupFields.config.up(database);

		expect(await database('directus_fields').select()).toEqual([
			{
				id: 1,
				collection: 'subscription_plans',
				field: 'exclusive_group',
				interface: 'input',
				required: 1,
				note: 'A payer runs one subscription of each group at a time',
				readonly: 0,
				hidden: 0,
			},
			{
				id: 2,
				collection: 'subscriptions',
				field: 'exclusive_group',
				interface: 'input',
				required: 0,
				note: 'Its plan\'s, kept along when the plan changes group',
				readonly: 1,
				hidden: 0,
			},
		]);

		await showExclusiveGroupFields.config.down(database);

		expect(await database('directus_fields').select()).toEqual([]);

		await database.destroy();
	});
});
