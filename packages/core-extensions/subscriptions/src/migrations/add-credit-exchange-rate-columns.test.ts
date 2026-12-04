import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { addCheckoutColumns } from './add-checkout-columns.js';
import { addCreditColumns } from './add-credit-columns.js';
import {
	addCreditExchangeRateColumns,
} from './add-credit-exchange-rate-columns.js';
import { createSubscriptionTables } from './create-subscription-tables.js';

describe('addCreditExchangeRateColumns', () => {
	test('adds the exchange rate columns to the events, then drops them', async () => {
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
		await addCreditColumns.config.up(database);
		await addCreditExchangeRateColumns.config.up(database);

		expect(Object.keys(await database('subscription_events').columnInfo()))
			.toEqual([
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
				'exchange_rate_date',
			]);

		await addCreditExchangeRateColumns.config.down(database);

		expect(Object.keys(await database('subscription_events').columnInfo()))
			.toEqual([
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
			]);

		await database.destroy();
	});
});
