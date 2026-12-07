import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { addCheckoutColumns } from './add-checkout-columns.js';
import { addCreditColumns } from './add-credit-columns.js';
import { createCreditsTable } from './create-credits-table.js';
import { createExchangeRatesTable } from './create-exchange-rates-table.js';
import { createSubscriptionTables } from './create-subscription-tables.js';

describe('createCreditsTable', () => {
	test('creates the credits pointing at both rows, then drops them', async () => {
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

		await database.schema.createTable('directus_collections', (table) => {
			table.string('collection');
			table.string('icon');
			table.boolean('hidden');
			table.integer('sort');
			table.string('group');
		});

		await createSubscriptionTables.config.up(database);
		await addCheckoutColumns.config.up(database);
		await addCreditColumns.config.up(database);
		await createExchangeRatesTable.config.up(database);
		await createCreditsTable.config.up(database);

		expect({
			creditColumns: Object.keys(
				await database('subscription_credits').columnInfo(),
			),
			creditKeys: await database.raw(
				'PRAGMA foreign_key_list(\'subscription_credits\')',
			),
			creditIndexes: await database.raw(
				'PRAGMA index_list(\'subscription_credits\')',
			),
			collectionRows: await database('directus_collections')
				.where('collection', 'subscription_credits'),
		}).toEqual({
			creditColumns: [
				'id',
				'subscription',
				'credited_subscription',
				'amount',
				'exchange_rate',
				'date_applied',
			],
			creditKeys: expect.arrayContaining([
				expect.objectContaining({
					table: 'subscriptions',
					from: 'subscription',
					to: 'id',
					on_delete: 'CASCADE',
				}),
				expect.objectContaining({
					table: 'subscriptions',
					from: 'credited_subscription',
					to: 'id',
					on_delete: 'RESTRICT',
				}),
				expect.objectContaining({
					table: 'subscription_exchange_rates',
					from: 'exchange_rate',
					to: 'id',
					on_delete: 'RESTRICT',
				}),
			]),
			creditIndexes: expect.arrayContaining([
				expect.objectContaining({
					name: 'subscription_credits_unapplied_unique',
					unique: 1,
					partial: 1,
				}),
			]),
			collectionRows: [
				{
					collection: 'subscription_credits',
					icon: 'redeem',
					hidden: 0,
					sort: 8,
					group: 'subscriptions',
				},
			],
		});

		await createCreditsTable.config.down(database);

		expect({
			hasCredits: await database.schema.hasTable('subscription_credits'),
			collectionRows: await database('directus_collections')
				.where('collection', 'subscription_credits'),
		}).toEqual({
			hasCredits: false,
			collectionRows: [],
		});

		await database.destroy();
	});

	test('refuses a second unapplied credit, not an applied one', async () => {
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

		await database.schema.createTable('directus_collections', (table) => {
			table.string('collection');
			table.string('icon');
			table.boolean('hidden');
			table.integer('sort');
			table.string('group');
		});

		await createSubscriptionTables.config.up(database);
		await addCheckoutColumns.config.up(database);
		await addCreditColumns.config.up(database);
		await createExchangeRatesTable.config.up(database);
		await createCreditsTable.config.up(database);

		await database('subscription_plans').insert({
			id: 901,
			code: 'pro901',
			name: 'Pro',
			policy: 'policy-1',
			amount: 4,
			currency: 'EUR',
			interval: '{"months":1}',
		});

		await database('subscriptions').insert([
			{
				id: 901,
				plan: 901,
				provider: 'stripe',
				status: 'active',
				date_created: new Date('2026-12-01T09:00:00Z'),
				date_updated: new Date('2026-12-01T09:00:00Z'),
			},
			{
				id: 902,
				plan: 901,
				provider: 'stripe',
				status: 'active',
				date_created: new Date('2026-12-01T09:00:00Z'),
				date_updated: new Date('2026-12-01T09:00:00Z'),
			},
			{
				id: 903,
				plan: 901,
				provider: 'mollie',
				status: 'pending',
				date_created: new Date('2026-12-01T09:00:00Z'),
				date_updated: new Date('2026-12-01T09:00:00Z'),
			},
			{
				id: 904,
				plan: 901,
				provider: 'mollie',
				status: 'pending',
				date_created: new Date('2026-12-01T09:00:00Z'),
				date_updated: new Date('2026-12-01T09:00:00Z'),
			},
		]);

		await database('subscription_credits').insert({
			amount: '2.00',
			credited_subscription: 901,
			date_applied: new Date('2026-12-01T10:00:00Z'),
			subscription: 902,
		});

		await database('subscription_credits').insert({
			amount: '6.00',
			credited_subscription: 901,
			subscription: 903,
		});

		await expect(database('subscription_credits').insert({
			amount: '6.00',
			credited_subscription: 901,
			subscription: 904,
		})).rejects.toThrow(
			'insert into `subscription_credits` (`amount`, `credited_subscription`,'
			+ ' `subscription`) values (\'6.00\', 901, 904) - SQLITE_CONSTRAINT:'
			+ ' UNIQUE constraint failed: subscription_credits.credited_subscription',
		);

		await database.destroy();
	});
});
