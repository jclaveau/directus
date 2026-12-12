import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { seedPlanFeatures } from './seed-plan-features.js';

describe('seedPlanFeatures', () => {
	test('lists each examples plan its features, then clears them', async () => {
		const database = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('subscription_plans', (table) => {
			table.increments('id');
			table.string('code');
			table.string('name');
			table.json('features');
		});

		await database('subscription_plans').insert([
			{ code: 'basic-month', name: 'Basic' },
			{ code: 'team-year', name: 'Team' },
			{ code: 'pro-month', name: 'Pro' },
			{ code: 'gold', name: 'Pro' },
		]);

		await seedPlanFeatures.config.up(database);

		expect(await database('subscription_plans').select('code', 'features'))
			.toEqual([
				{ code: 'basic-month', features: '["1 seat","Email support"]' },
				{
					code: 'team-year',
					features: '["3 seats","Shared workspace","Email support"]',
				},
				{
					code: 'pro-month',
					features: '["10 seats","Shared workspace","Priority support"]',
				},
				{ code: 'gold', features: null },
			]);

		await seedPlanFeatures.config.down(database);

		expect(await database('subscription_plans').select('code', 'features'))
			.toEqual([
				{ code: 'basic-month', features: null },
				{ code: 'team-year', features: null },
				{ code: 'pro-month', features: null },
				{ code: 'gold', features: null },
			]);

		await database.destroy();
	});
});
