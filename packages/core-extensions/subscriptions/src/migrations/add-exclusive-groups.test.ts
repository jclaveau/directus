import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { addCheckoutColumns } from './add-checkout-columns.js';
import { addExclusiveGroups } from './add-exclusive-groups.js';
import { createSubscriptionTables } from './create-subscription-tables.js';

describe('addExclusiveGroups', () => {
	test('gives each plan its code as group, its rows the plan\'s', async () => {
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

		await createSubscriptionTables.config.up(database);
		await addCheckoutColumns.config.up(database);

		await database('subscription_plans').insert([
			{
				code: 'monthly',
				name: 'Monthly',
				policy: 'policy-1',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
			},
			{
				code: 'yearly',
				name: 'Yearly',
				policy: 'policy-1',
				amount: 100,
				currency: 'EUR',
				interval: '{"years":1}',
			},
		]);

		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'stripe',
				payer: 'user-1',
				status: 'active',
				date_created: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-01T00:00:00Z'),
			},
			{
				plan: 2,
				provider: 'stripe',
				payer: 'user-1',
				status: 'active',
				date_created: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-01T00:00:00Z'),
			},
		]);

		await addExclusiveGroups.config.up(database);

		expect(await database('subscription_plans')
			.select('id', 'exclusive_group'))
			.toEqual([
				{ id: 1, exclusive_group: 'monthly' },
				{ id: 2, exclusive_group: 'yearly' },
			]);

		expect(await database('subscriptions').select('id', 'exclusive_group'))
			.toEqual([
				{ id: 1, exclusive_group: 'monthly' },
				{ id: 2, exclusive_group: 'yearly' },
			]);

		await database.destroy();
	});

	test.each(['pending', 'active', 'trialing', 'past_due'])(
		'refuses a second running %s row of the payer in the group',
		async (secondStatus) => {
			const database = knex({
				client: 'sqlite3',
				connection: { filename: ':memory:' },
				useNullAsDefault: true,
				pool: { min: 1, max: 1 },
			});

			await createSubscriptionTables.config.up(database);
			await addCheckoutColumns.config.up(database);
			await addExclusiveGroups.config.up(database);

			await database('subscription_plans').insert({
				code: 'monthly',
				exclusive_group: 'student',
				name: 'Monthly',
				policy: 'policy-1',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
			});

			await database('subscriptions').insert({
				plan: 1,
				exclusive_group: 'student',
				provider: 'stripe',
				payer: 'user-1',
				status: 'active',
				date_created: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-01T00:00:00Z'),
				cancel_at_period_end: false,
			});

			await expect(database('subscriptions').insert({
				plan: 1,
				exclusive_group: 'student',
				provider: 'mollie',
				payer: 'user-1',
				status: secondStatus,
				date_created: '2026-11-01',
				date_updated: '2026-11-01',
				cancel_at_period_end: false,
			})).rejects.toMatchObject({
				message: 'insert into `subscriptions` (`cancel_at_period_end`,'
				+ ' `date_created`, `date_updated`, `exclusive_group`, `payer`,'
				+ ' `plan`, `provider`, `status`) values (false, \'2026-11-01\','
				+ ` '2026-11-01', 'student', 'user-1', 1, 'mollie', '${secondStatus}')`
				+ ' - SQLITE_CONSTRAINT: UNIQUE constraint failed:'
				+ ' subscriptions.payer, subscriptions.exclusive_group',
			});

			await database.destroy();
		},
	);

	test.each([
		['active', true],
		['canceled', false],
		['incomplete', false],
		['expired', false],
	])(
		'stores a second %s row of the payer in the group, ending: %s',
		async (secondStatus, isSecondEnding) => {
			const database = knex({
				client: 'sqlite3',
				connection: { filename: ':memory:' },
				useNullAsDefault: true,
				pool: { min: 1, max: 1 },
			});

			await createSubscriptionTables.config.up(database);
			await addCheckoutColumns.config.up(database);
			await addExclusiveGroups.config.up(database);

			await database('subscription_plans').insert({
				code: 'monthly',
				exclusive_group: 'student',
				name: 'Monthly',
				policy: 'policy-1',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
			});

			await database('subscriptions').insert([
				{
					plan: 1,
					exclusive_group: 'student',
					provider: 'stripe',
					payer: 'user-1',
					status: 'active',
					date_created: new Date('2026-11-01T00:00:00Z'),
					date_updated: new Date('2026-11-01T00:00:00Z'),
					cancel_at_period_end: false,
				},
				{
					plan: 1,
					exclusive_group: 'student',
					provider: 'mollie',
					payer: 'user-1',
					status: secondStatus,
					date_created: new Date('2026-11-01T00:00:00Z'),
					date_updated: new Date('2026-11-01T00:00:00Z'),
					cancel_at_period_end: isSecondEnding,
				},
			]);

			expect(await database('subscriptions').select('id', 'status'))
				.toEqual([
					{ id: 1, status: 'active' },
					{ id: 2, status: secondStatus },
				]);

			await database.destroy();
		},
	);

	test('refuses a plan without a group, then drops both columns', async () => {
		const database = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await createSubscriptionTables.config.up(database);
		await addCheckoutColumns.config.up(database);
		await addExclusiveGroups.config.up(database);

		await expect(database('subscription_plans').insert({
			code: 'monthly',
			name: 'Monthly',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		})).rejects.toMatchObject({
			message: 'insert into `subscription_plans` (`amount`, `code`,'
				+ ' `currency`, `interval`, `name`, `policy`) values (10,'
				+ ' \'monthly\', \'EUR\', \'{"months":1}\', \'Monthly\','
				+ ' \'policy-1\') - SQLITE_CONSTRAINT: NOT NULL constraint failed:'
				+ ' subscription_plans.exclusive_group',
		});

		await addExclusiveGroups.config.down(database);

		expect(Object.keys(await database('subscriptions').columnInfo()))
			.not.toContain('exclusive_group');

		expect(Object.keys(await database('subscription_plans').columnInfo()))
			.not.toContain('exclusive_group');

		await database.destroy();
	});

	test('drops the running-group index as an index on postgres', async () => {
		const database = knex({ client: 'pg' });
		const sentQueries: string[] = [];

		database.client.acquireConnection = async () => ({});
		database.client.releaseConnection = async () => {};

		database.client._query = async (
			_connection: unknown,
			sentQuery: { sql: string },
		) => {
			sentQueries.push(sentQuery.sql);

			return sentQuery;
		};

		database.client.processResponse = () => [];

		await addExclusiveGroups.config.down(database);

		expect(sentQueries).toEqual([
			'drop index "subscriptions_running_group_unique"',
			'alter table "subscriptions" drop constraint'
			+ ' "subscriptions_plan_exclusive_group_foreign"',
			'alter table "subscriptions" drop column "exclusive_group"',
			'alter table "subscription_plans" drop constraint'
			+ ' "subscription_plans_id_exclusive_group_unique"',
			'alter table "subscription_plans" drop column "exclusive_group"',
		]);
	});
});
