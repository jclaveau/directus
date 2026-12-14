import { InvalidPayloadError } from '@directus/errors';
import { oneLine } from '@directus/utils';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from '../migrations/add-checkout-columns.js';
import { addCreditColumns } from '../migrations/add-credit-columns.js';
import {
	createExchangeRatesTable,
} from '../migrations/create-exchange-rates-table.js';
import { createCreditsTable } from '../migrations/create-credits-table.js';
import { createInvoicesTable } from '../migrations/create-invoices-table.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import type { SubscriptionProvider } from '../providers/types.js';
import { previewCheckout } from './preview-checkout.js';

let database: Knex;

beforeEach(async () => {
	vi.useFakeTimers({ now: new Date('2026-11-13T00:00:00Z'), toFake: ['Date'] });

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
	await createInvoicesTable.config.up(database);
	await createExchangeRatesTable.config.up(database);
	await createCreditsTable.config.up(database);

	await database('subscription_plans').insert([
		{
			code: 'basic',
			name: 'Basic',
			policy: 'policy-1',
			amount: 10,
			currency: 'eur',
			interval: '{"months":1}',
			status: 'active',
		},
		{
			code: 'pro',
			name: 'Pro',
			policy: 'policy-1',
			amount: 4,
			currency: 'eur',
			interval: '{"months":1}',
			status: 'active',
		},
	]);

	await database('subscriptions').insert({
		plan: 1,
		date_created: new Date('2026-10-01T00:00:00Z'),
		date_updated: new Date('2026-10-01T00:00:00Z'),
		payer: 'user-1',
		provider: 'stripe',
		provider_subscription_id: 'sub_1',
		status: 'active',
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
		currency: 'EUR',
		date_issued: new Date('2026-11-01T00:00:00Z'),
		date_updated: new Date('2026-11-01T00:00:00Z'),
	});
});

afterEach(async () => {
	vi.useRealTimers();
	await database.destroy();
});

describe('previewCheckout', () => {
	test.each([
		['mollie', [
			{ label: 'Pro', amount: '4.00' },
			{ label: 'Unused time of plan Basic (18 of 30 days)', amount: '-6.00' },
			{ label: '1 period paid by credit', amount: '4.00' },
		], '2.00', { start: '2026-12-13', end: '2027-01-13' }, oneLine`
			Your credit pays 1 period, yet Mollie charges a first payment today:
			it sets up the payment mandate Mollie needs to take the later
			payments.
		`],
		['stripe', [
			{ label: 'Pro', amount: '4.00' },
			{ label: 'Unused time of plan Basic (18 of 30 days)', amount: '-6.00' },
			{ label: 'Credit kept for later payments', amount: '2.00' },
		], '0.00', { start: '2026-11-13', end: '2026-12-13' }, undefined],
	])('charges %j %j today once the unused time comes off', async (
		providerName,
		checkoutLines,
		dueToday,
		dueTodayPeriod,
		dueTodayNote,
	) => {
		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			requestBody: { plan: 'pro', provider: providerName },
		})).resolves.toEqual({
			currency: 'EUR',
			lines: checkoutLines,
			due_today: dueToday,
			due_today_period: dueTodayPeriod,
			due_today_note: dueTodayNote,
			credited_at: '2026-11-13T00:00:00.000Z',
		});
	});

	test.each([
		[
			'2026-11-12',
			{
				label: 'Unused time of plan Old (18 of 30 days, 6.00 USD at 0.8000)',
				amount: '-4.80',
			},
			'6.80',
		],
		[
			'2026-11-07',
			{
				label: 'Unused time of plan Old not credited:'
					+ ' The newest "USD" rate is from "2026-11-07"',
				amount: '0.00',
			},
			'2.00',
		],
	])('converts at the newest rates of %j, or says why not', async (
		rateDate,
		foreignLine,
		keptAmount,
	) => {
		await database('subscription_exchange_rates').insert([
			{ rate_date: rateDate, currency: 'EUR', rate: 1 },
			{ rate_date: rateDate, currency: 'USD', rate: 1.25 },
		]);

		await database('subscription_plans').insert({
			code: 'old',
			name: 'Old',
			policy: 'policy-1',
			amount: 10,
			currency: 'usd',
			interval: '{"months":1}',
			status: 'active',
		});

		await database('subscriptions').insert({
			plan: 3,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			provider_subscription_id: 'sub_2',
			status: 'canceled',
			cancel_at_period_end: true,
			current_period_start: new Date('2026-11-01T00:00:00Z'),
			current_period_end: new Date('2026-12-01T00:00:00Z'),
		});

		await database('subscription_invoices').insert({
			subscription: 2,
			provider: 'stripe',
			provider_reference: 'in_2',
			status: 'paid',
			amount: 10,
			currency: 'USD',
			date_issued: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
		});

		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			requestBody: { plan: 'pro', provider: 'stripe' },
		})).resolves.toEqual({
			currency: 'EUR',
			lines: [
				{ label: 'Pro', amount: '4.00' },
				{ label: 'Unused time of plan Basic (18 of 30 days)', amount: '-6.00' },
				foreignLine,
				{ label: 'Credit kept for later payments', amount: keptAmount },
			],
			due_today: '0.00',
			due_today_period: { start: '2026-11-13', end: '2026-12-13' },
			credited_at: '2026-11-13T00:00:00.000Z',
		});
	});

	test.each([
		['day', [
			{ label: 'Basic', amount: '10.00' },
			{ label: 'Unused time of plan Basic (31 of 31 days)', amount: '-10.00' },
			{ label: '1 period paid by credit', amount: '10.00' },
		], '10.00', { start: '2027-01-04', end: '2027-02-04' }, oneLine`
			Your credit pays 1 period, yet Mollie charges a first payment today:
			it sets up the payment mandate Mollie needs to take the later
			payments.
		`],
		['hour', [
			{ label: 'Basic', amount: '10.00' },
			{ label: 'Unused time of plan Basic (743 of 744 hours)', amount: '-9.98' },
		], '0.02', { start: '2026-12-04', end: '2027-01-04' }, undefined],
		['second', [
			{ label: 'Basic', amount: '10.00' },
			{ label: 'Unused time of plan Basic', amount: '-9.98' },
		], '0.02', { start: '2026-12-04', end: '2027-01-04' }, undefined],
	] as const)('counts the unused time in whole %j: %j', async (
		creditTimeUnit,
		checkoutLines,
		dueToday,
		dueTodayPeriod,
		dueTodayNote,
	) => {
		vi.setSystemTime(new Date('2026-12-04T10:12:00Z'));

		await database('subscriptions').insert({
			plan: 1,
			date_created: new Date('2026-12-04T09:00:00Z'),
			date_updated: new Date('2026-12-04T09:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			provider_subscription_id: 'sub_2',
			status: 'canceled',
			cancel_at_period_end: true,
			current_period_start: new Date('2026-12-04T09:00:00Z'),
			current_period_end: new Date('2027-01-04T09:00:00Z'),
		});

		await database('subscription_invoices').insert({
			subscription: 2,
			provider: 'stripe',
			provider_reference: 'in_2',
			status: 'paid',
			amount: 10,
			currency: 'EUR',
			date_issued: new Date('2026-12-04T09:00:00Z'),
			date_updated: new Date('2026-12-04T09:00:00Z'),
		});

		await expect(previewCheckout({
			creditTimeUnit,
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			requestBody: { plan: 'basic', provider: 'mollie' },
		})).resolves.toEqual({
			currency: 'EUR',
			lines: checkoutLines,
			due_today: dueToday,
			due_today_period: dueTodayPeriod,
			due_today_note: dueTodayNote,
			credited_at: '2026-12-04T10:12:00.000Z',
		});
	});

	test.each([
		['13.00', [
			{ label: 'Basic', amount: '10.00' },
			{ label: 'Extra support', amount: '3.00' },
		], '13.00'],
		['10.00', [{ label: 'Basic', amount: '10.00' }], '10.00'],
	])('sells %j: the plan, then the extra on its own line', async (
		customAmount,
		checkoutLines,
		dueToday,
	) => {
		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-2',
			requestBody: {
				plan: 'basic',
				provider: 'mollie',
				custom_amount: customAmount,
			},
		})).resolves.toEqual({
			currency: 'EUR',
			lines: checkoutLines,
			due_today: dueToday,
			due_today_period: { start: '2026-11-13', end: '2026-12-13' },
			credited_at: '2026-11-13T00:00:00.000Z',
		});
	});

	test('takes the unused time off the custom amount', async () => {
		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			requestBody: {
				plan: 'basic',
				provider: 'mollie',
				custom_amount: '13.00',
			},
		})).resolves.toEqual({
			currency: 'EUR',
			lines: [
				{ label: 'Basic', amount: '10.00' },
				{ label: 'Extra support', amount: '3.00' },
				{ label: 'Unused time of plan Basic (18 of 30 days)', amount: '-6.00' },
			],
			due_today: '7.00',
			due_today_period: { start: '2026-11-13', end: '2026-12-13' },
			credited_at: '2026-11-13T00:00:00.000Z',
		});
	});

	test('ends the due period on the day Mollie starts charging', async () => {
		vi.setSystemTime(new Date('2027-01-31T00:00:00Z'));

		await database('subscriptions').insert({
			plan: 1,
			date_created: new Date('2027-01-31T00:00:00Z'),
			date_updated: new Date('2027-01-31T00:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			provider_subscription_id: 'sub_2',
			status: 'canceled',
			cancel_at_period_end: true,
			current_period_start: new Date('2027-01-31T00:00:00Z'),
			current_period_end: new Date('2027-02-28T00:00:00Z'),
		});

		await database('subscription_invoices').insert({
			subscription: 2,
			provider: 'stripe',
			provider_reference: 'in_2',
			status: 'paid',
			amount: 6,
			currency: 'EUR',
			date_issued: new Date('2027-01-31T00:00:00Z'),
			date_updated: new Date('2027-01-31T00:00:00Z'),
		});

		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			requestBody: { plan: 'pro', provider: 'mollie' },
		})).resolves.toEqual({
			currency: 'EUR',
			lines: [
				{ label: 'Pro', amount: '4.00' },
				{ label: 'Unused time of plan Basic (28 of 28 days)', amount: '-6.00' },
				{ label: '1 period paid by credit', amount: '4.00' },
			],
			due_today: '2.00',
			due_today_period: { start: '2027-02-28', end: '2027-03-31' },
			due_today_note: oneLine`
				Your credit pays 1 period, yet Mollie charges a first payment today:
				it sets up the payment mandate Mollie needs to take the later
				payments.
			`,
			credited_at: '2027-01-31T00:00:00.000Z',
		});
	});

	test.each([
		['9.00', '"custom_amount" must be at least "10.00", got "9.00"'],
		['13', '"custom_amount" must be an amount like "14.90", got "13"'],
	])('refuses a custom amount of %j as the checkout does', async (
		customAmount,
		refusalReason,
	) => {
		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-2',
			requestBody: {
				plan: 'basic',
				provider: 'mollie',
				custom_amount: customAmount,
			},
		})).rejects.toThrow(new InvalidPayloadError({ reason: refusalReason }));
	});

	test('takes no credit off a plan sold for 0.00', async () => {
		await database('subscription_plans').insert({
			code: 'free',
			name: 'Free',
			policy: 'policy-1',
			amount: 0,
			currency: 'eur',
			interval: '{"months":1}',
			status: 'active',
		});

		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
			]),
			userId: 'user-1',
			requestBody: { plan: 'free', provider: 'mollie' },
		})).resolves.toEqual({
			currency: 'EUR',
			lines: [{ label: 'Free', amount: '0.00' }],
			due_today: '0.00',
			due_today_period: { start: '2026-11-13', end: '2026-12-13' },
			credited_at: '2026-11-13T00:00:00.000Z',
		});
	});

	test.each([
		[1000, [{ label: 'Pro', amount: '4.00' }], '4.00'],
		[500, [
			{ label: 'Pro', amount: '4.00' },
			{ label: 'Unused time of plan Basic (18 of 30 days)', amount: '-3.00' },
		], '1.00'],
	])('takes %j refunded cents off the credit', async (
		refundedCents,
		checkoutLines,
		dueToday,
	) => {
		const readRefundedCents = vi.fn().mockResolvedValue(refundedCents);

		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['stripe', { readRefundedCents } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			requestBody: { plan: 'pro', provider: 'stripe' },
		})).resolves.toEqual({
			currency: 'EUR',
			lines: checkoutLines,
			due_today: dueToday,
			due_today_period: { start: '2026-11-13', end: '2026-12-13' },
			credited_at: '2026-11-13T00:00:00.000Z',
		});

		expect(readRefundedCents.mock.calls).toEqual([['in_1']]);
	});

	test(oneLine`
		credits the paid invoice of a provider no longer enabled as not
		refunded, with a warning
	`, async () => {
		const warnLogged = vi.fn();

		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: warnLogged },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
			]),
			userId: 'user-1',
			requestBody: { plan: 'pro', provider: 'mollie' },
		})).resolves.toEqual({
			currency: 'EUR',
			lines: [
				{ label: 'Pro', amount: '4.00' },
				{ label: 'Unused time of plan Basic (18 of 30 days)', amount: '-6.00' },
				{ label: '1 period paid by credit', amount: '4.00' },
			],
			due_today: '2.00',
			due_today_period: { start: '2026-12-13', end: '2027-01-13' },
			due_today_note: oneLine`
				Your credit pays 1 period, yet Mollie charges a first payment today:
				it sets up the payment mandate Mollie needs to take the later
				payments.
			`,
			credited_at: '2026-11-13T00:00:00.000Z',
		});

		expect(warnLogged.mock.calls).toEqual([[
			'The provider "stripe" is not enabled: the paid invoices of'
			+ ' subscription 1 count as not refunded',
		]]);
	});

	test('refuses a provider not enabled, as the checkout does', async () => {
		await expect(previewCheckout({
			creditTimeUnit: 'day',
			logger: { warn: vi.fn() },
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
				['stripe', {
					readRefundedCents: vi.fn().mockResolvedValue(0),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			requestBody: { plan: 'pro', provider: 'paypal' },
		})).rejects.toThrow(new InvalidPayloadError({
			reason: '"provider" must be one of ["mollie","stripe"], got "paypal"',
		}));
	});
});
