import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { addCheckoutColumns } from './add-checkout-columns.js';
import { addCreditColumns } from './add-credit-columns.js';
import { createSubscriptionTables } from './create-subscription-tables.js';

describe('addCreditColumns', () => {
	test('adds the period start and credit columns, then drops them', async () => {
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

		expect(Object.keys(await database('subscriptions').columnInfo()))
			.toEqual([
				'id',
				'plan',
				'continues',
				'provider',
				'provider_customer_id',
				'provider_subscription_id',
				'status',
				'current_period_end',
				'cancel_at_period_end',
				'user_updated',
				'date_created',
				'date_updated',
				'payer',
				'custom_amount',
				'billing_mismatch',
				'current_period_start',
				'checkout_credit',
			]);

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

		await addCreditColumns.config.down(database);

		expect(Object.keys(await database('subscriptions').columnInfo()))
			.toEqual([
				'id',
				'plan',
				'continues',
				'provider',
				'provider_customer_id',
				'provider_subscription_id',
				'status',
				'current_period_end',
				'cancel_at_period_end',
				'user_updated',
				'date_created',
				'date_updated',
				'payer',
				'custom_amount',
				'billing_mismatch',
			]);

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
			]);

		await database.destroy();
	});
});
