import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import { oneLine } from '@directus/utils';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from '../migrations/add-checkout-columns.js';
import { addCreditColumns } from '../migrations/add-credit-columns.js';
import {
	addExclusiveGroupTable,
} from '../migrations/add-exclusive-group-table.js';
import { addExclusiveGroups } from '../migrations/add-exclusive-groups.js';
import {
	addPendingCheckoutIndex,
} from '../migrations/add-pending-checkout-index.js';
import { createCreditsTable } from '../migrations/create-credits-table.js';
import {
	createExchangeRatesTable,
} from '../migrations/create-exchange-rates-table.js';
import { createInvoicesTable } from '../migrations/create-invoices-table.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import type { SubscriptionProvider } from '../providers/types.js';
import { createCheckout, selectSoldPlan } from './create-checkout.js';
import { readSoldCredit } from './read-resubscribe-credit.js';

// Spied, not replaced: the checkout still reads its credit from the rows.
vi.mock('./read-resubscribe-credit.js', async (importOriginal) => {
	const creditModule = await importOriginal<
		typeof import('./read-resubscribe-credit.js')
	>();

	return {
		...creditModule,
		readSoldCredit: vi.fn(creditModule.readSoldCredit),
	};
});

let database: Knex;

beforeEach(async () => {
	database = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
		pool: { min: 1, max: 1 },
	});

	await database.schema.createTable('directus_users', (table) => {
		table.uuid('id').primary();
		table.string('email');
	});

	await database('directus_users')
		.insert({ id: 'user-1', email: 'payer@example.com' });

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
	await createInvoicesTable.config.up(database);
	await createExchangeRatesTable.config.up(database);
	await createCreditsTable.config.up(database);
	await addExclusiveGroups.config.up(database);
	await addExclusiveGroupTable.config.up(database);
	await addPendingCheckoutIndex.config.up(database);
	vi.useFakeTimers({ now: new Date('2026-11-05T00:00:00Z'), toFake: ['Date'] });

	await database('subscription_plans').insert([
		{
			code: 'pro',
			name: 'Pro',
			policy: 'policy-1',
			amount: 9.9,
			currency: 'eur',
			interval: '{"months":1}',
			beneficiaries_max: 3,
			status: 'active',
		},
		{
			code: 'old',
			name: 'Old',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
			beneficiaries_max: 1,
			status: 'archived',
		},
		{
			code: 'locked',
			name: 'Locked',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
			beneficiaries_max: 1,
			status: 'subscriptions-locked',
		},
	]);
});

afterEach(async () => {
	vi.useRealTimers();
	await database.destroy();
});

describe('createCheckout', () => {
	test('seats the payer on a pending row, then opens the page', async () => {
		const stripeCheckout = vi.fn()
			.mockResolvedValue({
				url: 'https://checkout.stripe.com/c/pay/cs_1',
				inPageRefusal: null,
			});

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					createCheckout: stripeCheckout,
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok?order=7',
			},
		})).resolves.toEqual({
			subscription: 1,
			url: 'https://checkout.stripe.com/c/pay/cs_1',
		});

		expect(stripeCheckout).toHaveBeenCalledWith({
			directusSubscription: 1,
			payerEmail: 'payer@example.com',
			amount: { currency: 'EUR', value: '9.90' },
			interval: { months: 1, days: 0 },
			planName: 'Pro',
			redirectUrl: 'https://shop.example.com/ok?order=7',
		});

		expect(await database('subscriptions')
			.select('id', 'plan', 'provider', 'status', 'payer', 'custom_amount'))
			.toEqual([{
				id: 1,
				plan: 1,
				provider: 'stripe',
				status: 'pending',
				payer: 'user-1',
				custom_amount: null,
			}]);

		expect(await database('subscription_managers')
			.select('subscription', 'user'))
			.toEqual([{ subscription: 1, user: 'user-1' }]);

		expect(await database('subscription_beneficiaries')
			.select('subscription', 'user'))
			.toEqual([{ subscription: 1, user: 'user-1' }]);
	});

	test.each([
		[undefined, 6.92],
		// The preview's day: one more unused day than at the checkout's.
		['2026-11-04T23:30:00.000Z', 7.2],
	])(oneLine`
		stores the credit at "credited_at" %j, and the rate it converted at,
		for the activation
	`, async (creditedAt, creditAmount) => {
		await database('subscription_plans').insert({
			code: 'pro-usd',
			name: 'Pro USD',
			policy: 'policy-1',
			amount: 10,
			currency: 'USD',
			interval: '{"months":1}',
			beneficiaries_max: 1,
			status: 'archived',
		});

		await database('subscriptions').insert({
			plan: 4,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			cancel_at_period_end: true,
			current_period_start: new Date('2026-11-01T00:00:00Z'),
			current_period_end: new Date('2026-12-01T00:00:00Z'),
		});

		await database('subscription_invoices').insert({
			subscription: 1,
			provider: 'stripe',
			provider_reference: 'in_1',
			status: 'paid',
			amount: 10,
			currency: 'USD',
			date_issued: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
		});

		await database('subscription_exchange_rates').insert([
			{ id: 1, rate_date: '2026-11-04', currency: 'EUR', rate: 1 },
			{ id: 2, rate_date: '2026-11-04', currency: 'USD', rate: 1.25 },
		]);

		await createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
					createCheckout: vi.fn().mockResolvedValue({
						url: 'https://checkout.stripe.com/c/pay/cs_1',
						inPageRefusal: null,
					}),
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
				credited_at: creditedAt,
			},
		});

		expect(await database('subscription_credits'))
			.toEqual([
				{
					id: 1,
					subscription: 2,
					credited_subscription: 1,
					amount: creditAmount,
					exchange_rate: 1,
					date_applied: null,
				},
			]);
	});

	test(oneLine`
		expires the payer's pending row and its page, then takes its credit on
		a new row
	`, async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
				payer: 'user-1',
				provider: 'stripe',
				provider_subscription_id: 'sub_1',
				status: 'canceled',
				cancel_at_period_end: true,
				current_period_start: new Date('2026-11-01T00:00:00Z'),
				current_period_end: new Date('2026-12-01T00:00:00Z'),
			},
			{
				plan: 1,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
				payer: 'user-1',
				provider: 'stripe',
				provider_customer_id: 'cus_2',
				status: 'pending',
				cancel_at_period_end: false,
			},
		]);

		await database('subscription_credits').insert({
			subscription: 2,
			credited_subscription: 1,
			amount: 8.58,
		});

		await database('subscription_invoices').insert({
			subscription: 1,
			provider: 'stripe',
			provider_reference: 'in_1',
			status: 'paid',
			amount: 9.9,
			currency: 'EUR',
			date_issued: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
		});

		const expireOpenCheckout = vi.fn();

		const mollieCheckout = vi.fn()
			.mockResolvedValue({
				url: 'https://www.mollie.com/checkout/tr_3',
				inPageRefusal: null,
			});

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['mollie', {
					createCheckout: mollieCheckout,
				} as unknown as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
					expireOpenCheckout,
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'mollie',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).resolves.toEqual({
			subscription: 3,
			url: 'https://www.mollie.com/checkout/tr_3',
		});

		expect(expireOpenCheckout).toHaveBeenCalledWith({
			directusSubscription: 2,
			customerId: 'cus_2',
			createdAt: new Date('2026-11-04T00:00:00Z'),
		});

		expect(mollieCheckout).toHaveBeenCalledWith({
			directusSubscription: 3,
			payerEmail: 'payer@example.com',
			amount: { currency: 'EUR', value: '9.90' },
			interval: { months: 1, days: 0 },
			planName: 'Pro',
			redirectUrl: 'https://shop.example.com/ok',
			creditCents: 858,
		});

		expect(await database('subscriptions')
			.select('id', 'provider', 'status', 'date_updated'))
			.toEqual([
				{
					id: 1,
					provider: 'stripe',
					status: 'canceled',
					date_updated: 1_790_812_800_000,
				},
				{
					id: 2,
					provider: 'stripe',
					status: 'expired',
					date_updated: 1_793_836_800_000,
				},
				{
					id: 3,
					provider: 'mollie',
					status: 'pending',
					date_updated: 1_793_836_800_000,
				},
			]);

		expect(await database('subscription_credits'))
			.toEqual([
				{
					id: 2,
					subscription: 3,
					credited_subscription: 1,
					amount: 8.58,
					exchange_rate: null,
					date_applied: null,
				},
			]);
	});

	test(oneLine`
		reads the credit locking the credited rows, so a second checkout waits
	`, async () => {
		vi.mocked(readSoldCredit).mockClear();

		await createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					createCheckout: vi.fn().mockResolvedValue({
						url: 'https://checkout.stripe.com/c/pay/cs_1',
						inPageRefusal: null,
					}),
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
		});

		expect(vi.mocked(readSoldCredit).mock.calls).toEqual([[
			expect.anything(),
			{
				creditTimeUnit: 'day',
				payerId: 'user-1',
				currency: 'eur',
				creditedAt: new Date('2026-11-05T00:00:00Z'),
				creditRefunds: new Map(),
				soldCents: 990,
				lockCreditedRows: true,
			},
		]]);
	});

	test('refuses a pending row stored since the pages were expired', async () => {
		await database('subscriptions').insert({
			plan: 1,
			date_created: new Date('2026-11-04T00:00:00Z'),
			date_updated: new Date('2026-11-04T00:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			status: 'pending',
			cancel_at_period_end: false,
		});

		const stripeCheckout = vi.fn();

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					// A concurrent checkout replaces row 1 meanwhile.
					expireOpenCheckout: vi.fn(async () => {
						await database('subscriptions')
							.where('id', 1)
							.update({ status: 'expired' });

						await database('subscriptions').insert({
							plan: 1,
							date_created: new Date('2026-11-05T00:00:00Z'),
							date_updated: new Date('2026-11-05T00:00:00Z'),
							payer: 'user-1',
							provider: 'stripe',
							status: 'pending',
							cancel_at_period_end: false,
						});
					}),
					createCheckout: stripeCheckout,
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Checkout of subscription 2 is already in progress: pay it, or'
				+ ' check out again to replace it',
		}));

		expect(stripeCheckout).not.toHaveBeenCalled();

		expect(await database('subscriptions').select('id', 'status'))
			.toEqual([
				{ id: 1, status: 'expired' },
				{ id: 2, status: 'pending' },
			]);
	});

	test(oneLine`
		refuses while a paid page of the replaced row awaits its sync, and queues
		that sync
	`, async () => {
		await database('subscriptions').insert({
			plan: 1,
			date_created: new Date('2026-11-04T00:00:00Z'),
			date_updated: new Date('2026-11-04T00:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			status: 'pending',
			cancel_at_period_end: false,
		});

		const stripeCheckout = vi.fn();

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					expireOpenCheckout: vi.fn().mockResolvedValue({
						subscriptionId: 'sub_1',
						customerId: 'cus_1',
					}),
					composeResourceId: vi.fn().mockReturnValue('sub_1'),
					createCheckout: stripeCheckout,
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Pending subscription 1 is paid and being activated: wait for'
				+ ' it to finish before changing your subscriptions',
		}));

		expect(stripeCheckout).not.toHaveBeenCalled();

		expect(await database('subscriptions').select('id', 'status'))
			.toEqual([{ id: 1, status: 'pending' }]);

		expect(await database('subscription_sync_queue')
			.select('provider', 'resource_id', 'pending'))
			.toEqual([{ provider: 'stripe', resource_id: 'sub_1', pending: 1 }]);
	});

	test.each([
		['14.90', 14.9],
		['9.90', null],
	])('stores a custom_amount of %j as %j', async (customAmount, storedAmount) => {
		await createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					createCheckout: vi.fn().mockResolvedValue({
						url: 'https://pay',
						inPageRefusal: null,
					}),
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'stripe',
				custom_amount: customAmount,
				redirect_url: 'https://shop.example.com/ok',
			},
		});

		expect(await database('subscriptions').select('custom_amount'))
			.toEqual([{ custom_amount: storedAmount }]);
	});

	test('refuses the credit a paid row awaiting its sync takes', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
				payer: 'user-1',
				provider: 'stripe',
				provider_subscription_id: 'sub_1',
				status: 'canceled',
				cancel_at_period_end: true,
				current_period_start: new Date('2026-11-01T00:00:00Z'),
				current_period_end: new Date('2026-12-01T00:00:00Z'),
			},
			{
				plan: 1,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
				payer: 'user-1',
				provider: 'mollie',
				provider_customer_id: 'cst_2',
				provider_subscription_id: 'sub_2',
				status: 'pending',
				cancel_at_period_end: false,
			},
		]);

		await database('subscription_credits').insert({
			subscription: 2,
			credited_subscription: 1,
			amount: 8.58,
		});

		await database('subscription_invoices').insert({
			subscription: 1,
			provider: 'stripe',
			provider_reference: 'in_1',
			status: 'paid',
			amount: 9.9,
			currency: 'EUR',
			date_issued: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
		});

		const stripeCheckout = vi.fn();

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
					createCheckout: stripeCheckout,
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Pending subscription 2 already takes the credit of'
				+ ' subscription 1',
		}));

		expect(stripeCheckout).not.toHaveBeenCalled();

		expect(await database('subscriptions').select('id', 'status'))
			.toEqual([
				{ id: 1, status: 'canceled' },
				{ id: 2, status: 'pending' },
			]);
	});

	test('gives the credit back when the provider call fails', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
				payer: 'user-1',
				provider: 'stripe',
				provider_subscription_id: 'sub_1',
				status: 'canceled',
				cancel_at_period_end: true,
				current_period_start: new Date('2026-11-01T00:00:00Z'),
				current_period_end: new Date('2026-12-01T00:00:00Z'),
			},
			{
				plan: 1,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
				payer: 'user-1',
				provider: 'mollie',
				status: 'pending',
				cancel_at_period_end: false,
			},
		]);

		await database('subscription_invoices').insert({
			subscription: 1,
			provider: 'stripe',
			provider_reference: 'in_1',
			status: 'paid',
			amount: 9.9,
			currency: 'EUR',
			date_issued: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
		});

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['mollie', {
					createCheckout: vi.fn()
						.mockRejectedValue(new Error('Mollie is down')),
				} as unknown as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'mollie',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).rejects.toThrow(new Error('Mollie is down'));

		expect(await database('subscription_credits')).toEqual([]);

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['mollie', {
					createCheckout: vi.fn().mockResolvedValue({
						url: 'https://www.mollie.com/checkout/tr_3',
						inPageRefusal: null,
					}),
				} as unknown as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'mollie',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).resolves.toEqual({
			subscription: 4,
			url: 'https://www.mollie.com/checkout/tr_3',
		});

		expect(await database('subscriptions').select('id', 'status'))
			.toEqual([
				{ id: 1, status: 'canceled' },
				{ id: 2, status: 'expired' },
				{ id: 3, status: 'expired' },
				{ id: 4, status: 'pending' },
			]);

		expect(await database('subscription_credits')
			.select('subscription', 'credited_subscription', 'amount'))
			.toEqual([
				{ subscription: 4, credited_subscription: 1, amount: 8.58 },
			]);
	});

	test('refuses a plan seating fewer than the credited subscription', async () => {
		await database('directus_users')
			.insert({ id: 'user-2', email: 'friend@example.com' });

		await database('subscription_plans').insert({
			code: 'solo',
			name: 'Solo',
			policy: 'policy-1',
			amount: 5,
			currency: 'EUR',
			interval: '{"months":1}',
			beneficiaries_max: 1,
			status: 'active',
		});

		await database('subscriptions').insert({
			plan: 1,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			cancel_at_period_end: true,
			current_period_start: new Date('2026-11-01T00:00:00Z'),
			current_period_end: new Date('2026-12-01T00:00:00Z'),
		});

		await database('subscription_invoices').insert({
			subscription: 1,
			provider: 'stripe',
			provider_reference: 'in_1',
			status: 'paid',
			amount: 9.9,
			currency: 'EUR',
			date_issued: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
		});

		// A deleted user's row keeps its history, not its seat.
		await database('subscription_beneficiaries').insert([
			{ subscription: 1, user: 'user-1' },
			{ subscription: 1, user: 'user-2' },
			{ subscription: 1, user: null },
		]);

		const stripeCheckout = vi.fn();

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
					createCheckout: stripeCheckout,
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'solo',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Plan "solo" allows 1 beneficiaries, subscriptions [1]'
				+ ' seat 2',
		}));

		expect(stripeCheckout).not.toHaveBeenCalled();

		expect(await database('subscriptions').select('id'))
			.toEqual([{ id: 1 }]);
	});

	test('seats the payer once, on both the credited and the new row', async () => {
		await database('directus_users')
			.insert({ id: 'user-2', email: 'friend@example.com' });

		await database('subscription_plans').insert({
			code: 'duo',
			name: 'Duo',
			policy: 'policy-1',
			amount: 5,
			currency: 'EUR',
			interval: '{"months":1}',
			beneficiaries_max: 2,
			status: 'active',
		});

		await database('subscriptions').insert({
			plan: 1,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			cancel_at_period_end: true,
			current_period_start: new Date('2026-11-01T00:00:00Z'),
			current_period_end: new Date('2026-12-01T00:00:00Z'),
		});

		await database('subscription_invoices').insert({
			subscription: 1,
			provider: 'stripe',
			provider_reference: 'in_1',
			status: 'paid',
			amount: 9.9,
			currency: 'EUR',
			date_issued: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
		});

		await database('subscription_beneficiaries').insert([
			{ subscription: 1, user: 'user-1' },
			{ subscription: 1, user: 'user-2' },
		]);

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
					createCheckout: vi.fn().mockResolvedValue({
						url: 'https://checkout.stripe.com/c/pay/cs_1',
						inPageRefusal: null,
					}),
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'duo',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).resolves.toEqual({
			subscription: 2,
			url: 'https://checkout.stripe.com/c/pay/cs_1',
		});
	});

	test('hands the in-page form its client token', async () => {
		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					createCheckout: vi.fn().mockResolvedValue({
						clientToken: 'cs_1_secret_2',
						publishableKey: 'pk_test_1',
					}),
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).resolves.toEqual({
			subscription: 1,
			client_token: 'cs_1_secret_2',
			publishable_key: 'pk_test_1',
		});
	});

	test('stores the customer the checkout\'s payment is listed under', async () => {
		await createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['mollie', {
					createCheckout: vi.fn().mockResolvedValue({
						providerCustomerId: 'cst_5',
						clientToken: 'session_token_5',
						publishableKey: null,
					}),
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: {
				plan: 'pro',
				provider: 'mollie',
				redirect_url: 'https://shop.example.com/ok',
			},
		});

		expect(await database('subscriptions')
			.select('id', 'status', 'provider_customer_id'))
			.toEqual([{ id: 1, status: 'pending', provider_customer_id: 'cst_5' }]);
	});

	test('logs why the provider refused the in-page form', async () => {
		const checkoutLogger = { warn: vi.fn() };

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['mollie', {
					createCheckout: vi.fn().mockResolvedValue({
						url: 'https://www.mollie.com/checkout/tr_1',
						inPageRefusal: 'Mollie answered 422 to a session: "Beta"',
					}),
				} as unknown as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: checkoutLogger,
			requestBody: {
				plan: 'pro',
				provider: 'mollie',
				redirect_url: 'https://shop.example.com/ok',
			},
		})).resolves.toEqual({
			subscription: 1,
			url: 'https://www.mollie.com/checkout/tr_1',
		});

		expect(checkoutLogger.warn).toHaveBeenCalledWith(
			'"mollie" refused the in-page checkout of subscription 1, sent to its'
			+ ' page instead: "Mollie answered 422 to a session: \\"Beta\\""',
		);
	});

	test('refuses the public', async () => {
		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map(),
			checkoutUrlAllowList: [],
			userId: null,
			logger: { warn: vi.fn() },
			requestBody: {},
		})).rejects.toThrow(new ForbiddenError());
	});

	test.each([
		[
			{ plan: 'pro', provider: 'paypal' },
			'"provider" must be one of ["mollie","stripe"], got "paypal"',
		],
		[
			{ plan: 'pro' },
			'"provider" must be one of ["mollie","stripe"], got null',
		],
		[
			{ plan: 'pro', provider: 'stripe', custom_amount: '14.9' },
			'"custom_amount" must be an amount like "14.90", got "14.9"',
		],
		[
			{ plan: 'pro', provider: 'stripe', custom_amount: 14.9 },
			'"custom_amount" must be an amount like "14.90", got 14.9',
		],
		[
			{
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/other',
			},
			'URL "https://shop.example.com/other" can\'t be used to return from'
			+ ' a checkout',
		],
		[
			{
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://evil.example.com/ok',
			},
			'URL "https://evil.example.com/ok" can\'t be used to return from'
			+ ' a checkout',
		],
		[
			{ plan: 'pro', provider: 'stripe', redirect_url: 'not a url' },
			'URL "not a url" can\'t be used to return from a checkout',
		],
		[
			{ plan: 'pro', provider: 'stripe' },
			'URL null can\'t be used to return from a checkout',
		],
		[
			{
				plan: 'none',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
			'Plan "none" does not exist',
		],
		[
			{ plan: 7, provider: 'stripe', redirect_url: 'https://shop.example.com/ok' },
			'Plan 7 does not exist',
		],
		[
			{ provider: 'stripe', redirect_url: 'https://shop.example.com/ok' },
			'Plan null does not exist',
		],
		[
			{
				plan: 'old',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
			'Plan "old" is archived, it sells no more',
		],
		[
			{
				plan: 'locked',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
			},
			'Plan "locked" is "subscriptions-locked", it sells no more',
		],
		[
			{
				plan: 'pro',
				provider: 'stripe',
				custom_amount: '5.00',
				redirect_url: 'https://shop.example.com/ok',
			},
			'"custom_amount" must be at least "9.90", got "5.00"',
		],
		[
			{
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
				credited_at: '2026-11-04T22:59:59.999Z',
			},
			'"credited_at" is more than 1 hour old',
		],
		[
			{
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
				credited_at: '2026-11-05T00:00:00.001Z',
			},
			'"credited_at" "2026-11-05T00:00:00.001Z" is in the future',
		],
		[
			{
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
				credited_at: 'yesterday',
			},
			oneLine`
				"credited_at" must be an ISO time like "2026-12-08T23:50:00.000Z",
				got "yesterday"
			`,
		],
		[
			{
				plan: 'pro',
				provider: 'stripe',
				redirect_url: 'https://shop.example.com/ok',
				credited_at: 1_793_836_800_000,
			},
			oneLine`
				"credited_at" must be an ISO time like "2026-12-08T23:50:00.000Z",
				got 1793836800000
			`,
		],
	])('refuses %j, opening no page', async (requestBody, refusalReason) => {
		const stripeCheckout = vi.fn();

		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map([
				['stripe', {
					createCheckout: stripeCheckout,
				} as unknown as SubscriptionProvider],
				['mollie', {} as SubscriptionProvider],
			]),
			checkoutUrlAllowList: [new URL('https://shop.example.com/ok')],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody,
		})).rejects.toThrow(new InvalidPayloadError({ reason: refusalReason }));

		expect(stripeCheckout).not.toHaveBeenCalled();
		expect(await database('subscriptions')).toEqual([]);
	});

	test('reads a body that is no object as an empty one', async () => {
		await expect(createCheckout({
			creditTimeUnit: 'day',
			database,
			enabledProviders: new Map(),
			checkoutUrlAllowList: [],
			userId: 'user-1',
			logger: { warn: vi.fn() },
			requestBody: 'plan=pro',
		})).rejects.toThrow(new InvalidPayloadError({
			reason: '"provider" must be one of [], got null',
		}));
	});
});

describe('selectSoldPlan', () => {
	test('locks the plan on postgres, so a plan joining a group waits', () => {
		expect(selectSoldPlan(knex({ client: 'pg' }), 'pro')
			.toSQL()
			.toNative())
			.toEqual({
				sql: 'select "id", "code", "name", "status", "amount", "currency",'
					+ ' "interval", "beneficiaries_max"'
					+ ' from "subscription_plans"'
					+ ' where "code" = $1 limit $2 for share',
				bindings: ['pro', 1],
			});
	});
});
