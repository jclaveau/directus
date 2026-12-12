import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from './add-checkout-columns.js';
import { addCreditColumns } from './add-credit-columns.js';
import { addExclusiveGroupTable } from './add-exclusive-group-table.js';
import { addExclusiveGroups } from './add-exclusive-groups.js';
import { addPendingCheckoutIndex } from './add-pending-checkout-index.js';
import { createCreditsTable } from './create-credits-table.js';
import { createExchangeRatesTable } from './create-exchange-rates-table.js';
import { createSubscriptionTables } from './create-subscription-tables.js';

let database: Knex;

beforeEach(async () => {
	database = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
		pool: { min: 1, max: 1 },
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
	await addExclusiveGroups.config.up(database);
	await addExclusiveGroupTable.config.up(database);
	vi.useFakeTimers({ now: new Date('2026-11-05T00:00:00Z'), toFake: ['Date'] });

	await database('subscription_plans').insert([
		{
			code: 'solo',
			name: 'Solo',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		},
		{
			code: 'pro',
			name: 'Pro',
			policy: 'policy-1',
			amount: 20,
			currency: 'EUR',
			interval: '{"months":1}',
		},
		{
			code: 'max',
			name: 'Max',
			policy: 'policy-1',
			amount: 30,
			currency: 'EUR',
			interval: '{"months":1}',
		},
		{
			code: 'odd',
			name: 'Odd',
			policy: 'policy-1',
			amount: 40,
			currency: 'EUR',
			interval: '{"months":1}',
		},
	]);

	await database('subscriptions').insert([
		{
			plan: 1,
			provider: 'stripe',
			payer: 'user-1',
			status: 'pending',
			date_created: '2026-11-01',
			date_updated: '2026-11-01',
			cancel_at_period_end: false,
		},
		{
			plan: 2,
			provider: 'mollie',
			payer: 'user-1',
			status: 'pending',
			date_created: '2026-11-02',
			date_updated: '2026-11-02',
			cancel_at_period_end: false,
		},
		{
			plan: 3,
			provider: 'mollie',
			provider_subscription_id: 'sub_3',
			payer: 'user-1',
			status: 'pending',
			date_created: '2026-11-03',
			date_updated: '2026-11-03',
			cancel_at_period_end: false,
		},
		{
			plan: 1,
			provider: 'stripe',
			payer: 'user-2',
			status: 'pending',
			date_created: '2026-11-01',
			date_updated: '2026-11-01',
			cancel_at_period_end: false,
		},
		{
			plan: 4,
			provider: 'stripe',
			provider_subscription_id: 'sub_5',
			payer: 'user-1',
			status: 'canceled',
			date_created: '2026-10-01',
			date_updated: '2026-10-01',
			cancel_at_period_end: true,
		},
	]);

	await database('subscription_credits').insert([
		{ subscription: 1, credited_subscription: 3, amount: '4.00' },
		{ subscription: 2, credited_subscription: 5, amount: '5.00' },
	]);
});

afterEach(async () => {
	vi.useRealTimers();
	await database.destroy();
});

describe('addPendingCheckoutIndex', () => {
	test(
		'expires all but the newest unbound pending row of a payer, credits too',
		async () => {
			await addPendingCheckoutIndex.config.up(database);

			expect(await database('subscriptions')
				.select('id', 'status', 'date_updated'))
				.toEqual([
					{ id: 1, status: 'expired', date_updated: 1_793_836_800_000 },
					{ id: 2, status: 'pending', date_updated: '2026-11-02' },
					{ id: 3, status: 'pending', date_updated: '2026-11-03' },
					{ id: 4, status: 'pending', date_updated: '2026-11-01' },
					{ id: 5, status: 'canceled', date_updated: '2026-10-01' },
				]);

			expect(await database('subscription_credits')
				.select('subscription', 'amount'))
				.toEqual([{ subscription: 2, amount: 5 }]);
		},
	);

	test('refuses a second unbound pending row of a payer', async () => {
		await addPendingCheckoutIndex.config.up(database);

		await expect(database('subscriptions').insert({
			plan: 4,
			provider: 'mollie',
			payer: 'user-1',
			status: 'pending',
			date_created: '2026-11-04',
			date_updated: '2026-11-04',
			cancel_at_period_end: false,
		})).rejects.toMatchObject({
			message: 'insert into `subscriptions` (`cancel_at_period_end`,'
				+ ' `date_created`, `date_updated`, `payer`, `plan`, `provider`,'
				+ ' `status`) values (false, \'2026-11-04\', \'2026-11-04\','
				+ ' \'user-1\', 4, \'mollie\', \'pending\') - SQLITE_CONSTRAINT:'
				+ ' UNIQUE constraint failed: subscriptions.payer',
		});
	});

	test('stores a pending row a payment bound beside an unbound one', async () => {
		await addPendingCheckoutIndex.config.up(database);

		await database('subscriptions').insert({
			plan: 4,
			provider: 'mollie',
			provider_subscription_id: 'sub_6',
			payer: 'user-1',
			status: 'pending',
			date_created: '2026-11-04',
			date_updated: '2026-11-04',
			cancel_at_period_end: false,
		});

		expect(await database('subscriptions')
			.select('id')
			.where('payer', 'user-1')
			.andWhere('status', 'pending'))
			.toEqual([{ id: 2 }, { id: 3 }, { id: 6 }]);
	});

	test('drops the index', async () => {
		await addPendingCheckoutIndex.config.up(database);
		await addPendingCheckoutIndex.config.down(database);

		await database('subscriptions').insert({
			plan: 4,
			provider: 'mollie',
			payer: 'user-1',
			status: 'pending',
			date_created: '2026-11-04',
			date_updated: '2026-11-04',
			cancel_at_period_end: false,
		});

		expect(await database('sqlite_master')
			.select('name')
			.where('name', 'subscriptions_pending_checkout_unique'))
			.toEqual([]);
	});
});
