import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { addCheckoutColumns } from './add-checkout-columns.js';
import { addCreditColumns } from './add-credit-columns.js';
import { createExchangeRatesTable } from './create-exchange-rates-table.js';
import { createSubscriptionTables } from './create-subscription-tables.js';

describe('createExchangeRatesTable', () => {
	test(
		'creates the rates and the event column pointing at them, then drops them',
		async () => {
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

			expect({
				rateColumns: Object.keys(
					await database('subscription_exchange_rates').columnInfo(),
				),
				eventColumns: Object.keys(
					await database('subscription_events').columnInfo(),
				),
				eventKeys: await database.raw(
					'PRAGMA foreign_key_list(\'subscription_events\')',
				),
				eventIndexes: await database.raw(
					'PRAGMA index_list(\'subscription_events\')',
				),
				collectionRows: await database('directus_collections').select(),
			}).toEqual({
				rateColumns: ['id', 'rate_date', 'currency', 'rate'],
				eventColumns: [
					'id',
					'subscription',
					'status',
					'current_period_end',
					'cancel_at_period_end',
					'source',
					'user',
					'date_created',
					'payload',
					'current_period_start',
					'amount',
					'exchange_rate',
				],
				eventKeys: expect.arrayContaining([
					expect.objectContaining({
						table: 'subscription_exchange_rates',
						from: 'exchange_rate',
						to: 'id',
						on_delete: 'RESTRICT',
					}),
				]),
				eventIndexes: expect.arrayContaining([
					expect.objectContaining({
						name: 'subscription_events_exchange_rate_index',
					}),
				]),
				collectionRows: [
					{
						collection: 'subscription_exchange_rates',
						icon: 'currency_exchange',
						hidden: 0,
						sort: 7,
						group: 'subscriptions',
					},
				],
			});

			await createExchangeRatesTable.config.down(database);

			expect({
				hasRates: await database.schema.hasTable('subscription_exchange_rates'),
				hasEventRate: await database.schema.hasColumn(
					'subscription_events',
					'exchange_rate',
				),
				collectionRows: await database('directus_collections').select(),
			}).toEqual({
				hasRates: false,
				hasEventRate: false,
				collectionRows: [],
			});

			await database.destroy();
		},
	);
});
