import { oneLine } from '@directus/utils';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from '../migrations/add-checkout-columns.js';
import { addCreditColumns } from '../migrations/add-credit-columns.js';
import { createInvoicesTable } from '../migrations/create-invoices-table.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import {
	readResubscribeCredit,
	splitCheckoutCredit,
} from './read-resubscribe-credit.js';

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
	await createInvoicesTable.config.up(database);

	await database('subscription_plans').insert([
		{
			code: 'pro',
			name: 'Pro',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		},
		{
			code: 'pro-usd',
			name: 'Pro USD',
			policy: 'policy-1',
			amount: 10,
			currency: 'USD',
			interval: '{"months":1}',
		},
	]);
});

afterEach(async () => {
	await database.destroy();
});

describe('readResubscribeCredit', () => {
	test(oneLine`
		credits the unused share of the paid period, less what it already
		gave
	`, async () => {
		await database('subscriptions').insert([
			{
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
			},
			{
				plan: 1,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
				payer: 'user-1',
				provider: 'mollie',
				provider_subscription_id: 'sub_2',
				status: 'active',
				cancel_at_period_end: false,
				current_period_start: new Date('2026-11-01T00:00:00Z'),
				current_period_end: new Date('2026-12-01T00:00:00Z'),
			},
			{
				plan: 2,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
				payer: 'user-1',
				provider: 'stripe',
				provider_subscription_id: 'sub_3',
				status: 'canceled',
				cancel_at_period_end: true,
				current_period_start: new Date('2026-11-01T00:00:00Z'),
				current_period_end: new Date('2026-12-01T00:00:00Z'),
			},
		]);

		await database('subscription_invoices').insert([1, 2, 3].map((invoicedId) => {
			return {
				subscription: invoicedId,
				provider: 'stripe',
				provider_reference: `in_${invoicedId}`,
				status: 'paid',
				amount: 10,
				currency: 'EUR',
				date_issued: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-01T00:00:00Z'),
			};
		}));

		await database('subscription_events').insert({
			subscription: 1,
			status: 'canceled',
			cancel_at_period_end: true,
			source: 'credit_applied',
			amount: '1.00',
			date_created: new Date('2026-11-02T00:00:00Z'),
		});

		await expect(readResubscribeCredit(database, {
			payerId: 'user-1',
			currency: 'eur',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
			readEcbRates: vi.fn().mockResolvedValue({
				rateDate: '2026-11-12',
				eurRates: { EUR: 1, USD: 1.25 },
			}),
		})).resolves.toEqual({
			creditCents: 980,
			creditShares: [
				{
					subscriptionId: 1,
					planName: 'Pro',
					creditCents: 500,
					sourceCents: 500,
					sourceCurrency: 'EUR',
					exchangeRate: null,
					rateDate: null,
				},
				{
					subscriptionId: 3,
					planName: 'Pro USD',
					creditCents: 480,
					sourceCents: 600,
					sourceCurrency: 'USD',
					exchangeRate: 0.8,
					rateDate: '2026-11-12',
				},
			],
			uncreditedShares: [],
		});
	});

	test('reads no ECB rate for a credit in the sold currency', async () => {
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
			amount: 10,
			currency: 'EUR',
			date_issued: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
		});

		const readEcbRates = vi.fn();

		await readResubscribeCredit(database, {
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
			readEcbRates,
		});

		expect(readEcbRates).not.toHaveBeenCalled();
	});

	test.each([
		[
			vi.fn().mockRejectedValue(new Error('socket hang up')),
			'The ECB exchange rates could not be read: "socket hang up"',
		],
		[
			vi.fn().mockResolvedValue({
				rateDate: '2026-11-12',
				eurRates: { EUR: 1 },
			}),
			'The ECB lists no rate for "USD"',
		],
	])('credits nothing it cannot convert, saying why: %#', async (
		readEcbRates,
		refusalReason,
	) => {
		await database('subscriptions').insert({
			plan: 2,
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

		await expect(readResubscribeCredit(database, {
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
			readEcbRates,
		})).resolves.toEqual({
			creditCents: 0,
			creditShares: [],
			uncreditedShares: [
				{ subscriptionId: 1, planName: 'Pro USD', refusalReason },
			],
		});
	});

	test('credits nothing on a row no provider period dates', async () => {
		await database('subscriptions').insert({
			plan: 1,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			cancel_at_period_end: true,
			current_period_end: new Date('2026-12-01T00:00:00Z'),
		});

		await expect(readResubscribeCredit(database, {
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
		})).resolves.toEqual({
			creditCents: 0,
			creditShares: [],
			uncreditedShares: [],
		});
	});
});

describe('splitCheckoutCredit', () => {
	test.each([
		[{ soldCents: 1490, creditCents: 495 }, 0, 995],
		[{ soldCents: 1490, creditCents: 2980 }, 2, 1490],
		[{ soldCents: 1490, creditCents: 3100 }, 2, 1370],
	])('splits %j into %j periods and %j charged', (
		creditTerms,
		coveredPeriods,
		firstPaymentCents,
	) => {
		expect(splitCheckoutCredit(creditTerms))
			.toEqual({ coveredPeriods, firstPaymentCents });
	});
});
