import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { addPlanFeatures } from './add-plan-features.js';
import { createSubscriptionTables } from './create-subscription-tables.js';

describe('addPlanFeatures', () => {
	test('adds the features column and its field, then drops both', async () => {
		const database = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('directus_users', (table) => {
			table.uuid('id')
				.primary();
		});

		await database.schema.createTable('directus_fields', (table) => {
			table.increments('id');
			table.string('collection');
			table.string('field');
			table.string('special');
			table.string('interface');
			table.string('note');
			table.boolean('readonly');
			table.boolean('hidden');
		});

		await createSubscriptionTables.config.up(database);
		await addPlanFeatures.config.up(database);

		expect(await database('subscription_plans').columnInfo('features'))
			.toEqual({
				type: 'json',
				maxLength: null,
				nullable: true,
				defaultValue: null,
			});

		expect(await database('directus_fields').select()).toEqual([
			{
				id: 1,
				collection: 'subscription_plans',
				field: 'features',
				special: 'cast-json',
				interface: 'tags',
				note: 'Listed on the plan card, one line per tag',
				readonly: 0,
				hidden: 0,
			},
		]);

		await addPlanFeatures.config.down(database);

		expect(Object.keys(await database('subscription_plans').columnInfo()))
			.not.toContain('features');

		expect(await database('directus_fields').select()).toEqual([]);

		await database.destroy();
	});
});
