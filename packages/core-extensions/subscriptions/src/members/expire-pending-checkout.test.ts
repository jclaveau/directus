import { oneLine } from '@directus/utils';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from '../migrations/add-checkout-columns.js';
import { addCreditColumns } from '../migrations/add-credit-columns.js';
import { createCreditsTable } from '../migrations/create-credits-table.js';
import {
	createExchangeRatesTable,
} from '../migrations/create-exchange-rates-table.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import type { SubscriptionProvider } from '../providers/types.js';
import {
	expireCheckoutPage,
	expirePendingCheckout,
} from './expire-pending-checkout.js';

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
	vi.useFakeTimers({ now: new Date('2026-11-05T00:00:00Z'), toFake: ['Date'] });

	await database('subscription_plans').insert({
		code: 'pro',
		name: 'Pro',
		policy: 'policy-1',
		amount: 10,
		currency: 'EUR',
		interval: '{"months":1}',
	});
});

afterEach(async () => {
	vi.useRealTimers();
	await database.destroy();
});

describe('expirePendingCheckout', () => {
	test.each([
		['pending', null, true, 'expired', [{ subscription: 1, applied: 1 }]],
		[
			'pending',
			'sub_1',
			false,
			'pending',
			[{ subscription: 1, applied: 0 }, { subscription: 1, applied: 1 }],
		],
		[
			'active',
			null,
			false,
			'active',
			[{ subscription: 1, applied: 0 }, { subscription: 1, applied: 1 }],
		],
	])(oneLine`
		expires a %s row bound to %j: %j, %s, its unapplied credits gone, the
		applied one kept
	`, async (
		storedStatus,
		providerSubscriptionId,
		isExpired,
		expectedStatus,
		expectedCredits,
	) => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'stripe',
				provider_subscription_id: providerSubscriptionId,
				status: storedStatus,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'stripe',
				provider_subscription_id: 'sub_old',
				status: 'canceled',
				date_created: new Date('2026-09-01T00:00:00Z'),
				date_updated: new Date('2026-09-01T00:00:00Z'),
			},
		]);

		await database('subscription_credits').insert([
			{ subscription: 1, credited_subscription: 2, amount: '4.00' },
			{
				subscription: 1,
				credited_subscription: 2,
				amount: '1.00',
				date_applied: new Date('2026-11-04T00:00:00Z'),
			},
		]);

		await expect(database.transaction((trx) => {
			return expirePendingCheckout(trx, 1);
		})).resolves.toBe(isExpired);

		expect(await database('subscriptions')
			.select('status')
			.where('id', 1))
			.toEqual([{ status: expectedStatus }]);

		expect(await database('subscription_credits')
			.select('subscription', database.raw('?? is not null as ??', [
				'date_applied',
				'applied',
			]))
			.orderBy('id'))
			.toEqual(expectedCredits);
	});
});

describe('expireCheckoutPage', () => {
	test('asks the row\'s provider to expire its open page', async () => {
		const expireOpenCheckout = vi.fn().mockResolvedValue(null);

		await expect(expireCheckoutPage(
			new Map([
				['stripe', { expireOpenCheckout } as unknown as SubscriptionProvider],
			]),
			{
				id: 7,
				provider: 'stripe',
				provider_customer_id: 'cus_7',
				date_created: 1_793_750_400_000,
			},
		)).resolves.toBeNull();

		expect(expireOpenCheckout).toHaveBeenCalledWith({
			directusSubscription: 7,
			customerId: 'cus_7',
			createdAt: new Date('2026-11-04T00:00:00Z'),
		});
	});

	test('leaves the page of a provider that closes none', async () => {
		await expect(expireCheckoutPage(
			new Map([['mollie', {} as unknown as SubscriptionProvider]]),
			{
				id: 7,
				provider: 'mollie',
				provider_customer_id: null,
				date_created: 1_793_750_400_000,
			},
		)).resolves.toBeNull();
	});

	test('resolves to the resource id of the subscription a page paid', async () => {
		const composeResourceId = vi.fn().mockReturnValue('sub_7');

		await expect(expireCheckoutPage(
			new Map([
				['stripe', {
					expireOpenCheckout: vi.fn().mockResolvedValue({
						subscriptionId: 'sub_7',
						customerId: 'cus_7',
					}),
					composeResourceId,
				} as unknown as SubscriptionProvider],
			]),
			{
				id: 7,
				provider: 'stripe',
				provider_customer_id: null,
				date_created: 1_793_750_400_000,
			},
		)).resolves.toBe('sub_7');

		expect(composeResourceId).toHaveBeenCalledWith({
			subscriptionId: 'sub_7',
			customerId: 'cus_7',
		});
	});
});
