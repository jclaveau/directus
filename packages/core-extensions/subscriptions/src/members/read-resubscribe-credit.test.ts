import { oneLine } from '@directus/utils';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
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
import {
	readResubscribeCredit,
	selectCreditedRows,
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
	await createExchangeRatesTable.config.up(database);
	await createCreditsTable.config.up(database);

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

		await database('subscription_exchange_rates').insert([
			{ id: 1, rate_date: '2026-11-11', currency: 'EUR', rate: 1 },
			{ id: 2, rate_date: '2026-11-11', currency: 'USD', rate: 1.5 },
			{ id: 3, rate_date: '2026-11-12', currency: 'EUR', rate: 1 },
			{ id: 4, rate_date: '2026-11-12', currency: 'USD', rate: 1.25 },
		]);

		await expect(readResubscribeCredit(database, {
			creditTimeUnit: 'day',
			payerId: 'user-1',
			currency: 'eur',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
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
					exchangeRateId: null,
					unusedUnits: 18,
					periodUnits: 30,
				},
				{
					subscriptionId: 3,
					planName: 'Pro USD',
					creditCents: 480,
					sourceCents: 600,
					sourceCurrency: 'USD',
					exchangeRate: { sourceEurRate: 1.25, soldEurRate: 1 },
					exchangeRateId: 3,
					unusedUnits: 18,
					periodUnits: 30,
				},
			],
			uncreditedShares: [],
		});
	});

	test.each([
		['second', '2026-12-04T10:12:00Z', 998, 2_674_080, 2_678_400],
		['second', '2026-12-20T10:00:00Z', 482, 1_292_400, 2_678_400],
		['minute', '2026-12-04T10:12:00Z', 998, 44_568, 44_640],
		['hour', '2026-12-04T10:12:00Z', 998, 743, 744],
		['hour', '2026-12-20T10:00:00Z', 482, 359, 744],
		['day', '2026-12-04T10:12:00Z', 1000, 31, 31],
		['day', '2026-12-20T10:00:00Z', 483, 15, 31],
	] as const)('counts the whole %j gone by at %j as used', async (
		creditTimeUnit,
		creditedAt,
		creditCents,
		unusedUnits,
		periodUnits,
	) => {
		await database('subscriptions').insert({
			plan: 1,
			date_created: new Date('2026-12-04T09:00:00Z'),
			date_updated: new Date('2026-12-04T09:00:00Z'),
			payer: 'user-1',
			provider: 'stripe',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			cancel_at_period_end: true,
			current_period_start: new Date('2026-12-04T09:00:00Z'),
			current_period_end: new Date('2027-01-04T09:00:00Z'),
		});

		await database('subscription_invoices').insert({
			subscription: 1,
			provider: 'stripe',
			provider_reference: 'in_1',
			status: 'paid',
			amount: 10,
			currency: 'EUR',
			date_issued: new Date('2026-12-04T09:00:00Z'),
			date_updated: new Date('2026-12-04T09:00:00Z'),
		});

		await expect(readResubscribeCredit(database, {
			creditTimeUnit,
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date(creditedAt),
		})).resolves.toEqual({
			creditCents,
			creditShares: [
				{
					subscriptionId: 1,
					planName: 'Pro',
					creditCents,
					sourceCents: creditCents,
					sourceCurrency: 'EUR',
					exchangeRate: null,
					exchangeRateId: null,
					unusedUnits,
					periodUnits,
				},
			],
			uncreditedShares: [],
		});
	});

	test('credits only the last row of a resume chain', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
				payer: 'user-1',
				provider: 'mollie',
				provider_subscription_id: 'sub_chain_1',
				status: 'canceled',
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
				provider_subscription_id: 'sub_chain_2',
				status: 'active',
				cancel_at_period_end: true,
				continues: 1,
				current_period_start: new Date('2026-11-01T00:00:00Z'),
				current_period_end: new Date('2026-12-01T00:00:00Z'),
			},
		]);

		await database('subscription_invoices').insert([
			{
				subscription: 1,
				provider: 'mollie',
				provider_reference: 'tr_1',
				status: 'paid',
				amount: 10,
				currency: 'EUR',
				date_issued: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-01T00:00:00Z'),
			},
			{
				subscription: 2,
				provider: 'mollie',
				provider_reference: 'tr_2',
				status: 'paid',
				amount: 10,
				currency: 'EUR',
				date_issued: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-01T00:00:00Z'),
			},
		]);

		await expect(readResubscribeCredit(database, {
			creditTimeUnit: 'day',
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
		})).resolves.toEqual({
			creditCents: 600,
			creditShares: [
				{
					subscriptionId: 2,
					planName: 'Pro',
					creditCents: 600,
					sourceCents: 600,
					sourceCurrency: 'EUR',
					exchangeRate: null,
					exchangeRateId: null,
					unusedUnits: 18,
					periodUnits: 30,
				},
			],
			uncreditedShares: [],
		});
	});

	test('counts the credit a row received in its period like money', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				date_created: new Date('2098-12-01T00:00:00Z'),
				date_updated: new Date('2098-12-01T00:00:00Z'),
				payer: 'user-1',
				provider: 'mollie',
				provider_subscription_id: 'sub_old_1',
				status: 'canceled',
				cancel_at_period_end: false,
				current_period_start: new Date('2099-01-01T00:00:00Z'),
				current_period_end: new Date('2099-02-01T00:00:00Z'),
			},
			{
				plan: 1,
				date_created: new Date('2098-12-01T00:00:00Z'),
				date_updated: new Date('2098-12-01T00:00:00Z'),
				payer: 'user-1',
				provider: 'mollie',
				provider_subscription_id: 'sub_pro_2',
				status: 'canceled',
				cancel_at_period_end: false,
				current_period_start: new Date('2099-01-01T00:00:00Z'),
				current_period_end: new Date('2099-04-01T00:00:00Z'),
			},
		]);

		await database('subscription_invoices').insert({
			subscription: 2,
			provider: 'mollie',
			provider_reference: 'tr_2',
			status: 'paid',
			amount: 2,
			currency: 'EUR',
			date_issued: new Date('2099-01-01T00:00:00Z'),
			date_updated: new Date('2099-01-01T00:00:00Z'),
		});

		await database('subscription_credits').insert([
			{
				subscription: 2,
				credited_subscription: 1,
				amount: '10.00',
				date_applied: new Date('2099-01-01T00:00:00Z'),
			},
			{
				subscription: 2,
				credited_subscription: 1,
				amount: '5.00',
				date_applied: new Date('2098-12-01T00:00:00Z'),
			},
		]);

		await expect(readResubscribeCredit(database, {
			creditTimeUnit: 'day',
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2099-02-01T00:00:00Z'),
		})).resolves.toEqual({
			creditCents: 786,
			creditShares: [
				{
					subscriptionId: 2,
					planName: 'Pro',
					creditCents: 786,
					sourceCents: 786,
					sourceCurrency: 'EUR',
					exchangeRate: null,
					exchangeRateId: null,
					unusedUnits: 59,
					periodUnits: 90,
				},
			],
			uncreditedShares: [],
		});
	});

	test('credits the sold currency while no ECB rate is stored', async () => {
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

		await expect(readResubscribeCredit(database, {
			creditTimeUnit: 'day',
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
		})).resolves.toEqual({
			creditCents: 600,
			creditShares: [
				{
					subscriptionId: 1,
					planName: 'Pro',
					creditCents: 600,
					sourceCents: 600,
					sourceCurrency: 'EUR',
					exchangeRate: null,
					exchangeRateId: null,
					unusedUnits: 18,
					periodUnits: 30,
				},
			],
			uncreditedShares: [],
		});
	});

	test('converts at the day of the rate the checkout stored', async () => {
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

		await database('subscription_exchange_rates').insert([
			{ id: 1, rate_date: '2026-10-01', currency: 'EUR', rate: 1 },
			{ id: 2, rate_date: '2026-10-01', currency: 'USD', rate: 1.2 },
			{ id: 3, rate_date: '2026-11-12', currency: 'EUR', rate: 1 },
			{ id: 4, rate_date: '2026-11-12', currency: 'USD', rate: 1.25 },
		]);

		await expect(readResubscribeCredit(database, {
			creditTimeUnit: 'day',
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
			checkoutExchangeRateId: 1,
		})).resolves.toEqual({
			creditCents: 500,
			creditShares: [
				{
					subscriptionId: 1,
					planName: 'Pro USD',
					creditCents: 500,
					sourceCents: 600,
					sourceCurrency: 'USD',
					exchangeRate: { sourceEurRate: 1.2, soldEurRate: 1 },
					exchangeRateId: 1,
					unusedUnits: 18,
					periodUnits: 30,
				},
			],
			uncreditedShares: [],
		});
	});

	test('credits no other currency while no ECB rate is stored', async () => {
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
			creditTimeUnit: 'day',
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
		})).resolves.toEqual({
			creditCents: 0,
			creditShares: [],
			uncreditedShares: [
				{
					subscriptionId: 1,
					planName: 'Pro USD',
					refusalReason: 'No ECB exchange rate is stored yet',
				},
			],
		});
	});

	test('fails on a rate read error rather than credit nothing', async () => {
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

		await database.schema.dropTable('subscription_exchange_rates');

		await expect(readResubscribeCredit(database, {
			creditTimeUnit: 'day',
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
		})).rejects.toMatchObject({
			message: 'select `rate_date` from `subscription_exchange_rates`'
				+ ' order by `rate_date` desc limit 1 - SQLITE_ERROR: no such'
				+ ' table: subscription_exchange_rates',
		});
	});

	test.each([
		[
			[{ id: 1, rate_date: '2026-11-12', currency: 'EUR', rate: 1 }],
			undefined,
			'The ECB lists no rate for "USD"',
		],
		[
			[
				{ id: 1, rate_date: '2026-11-07', currency: 'EUR', rate: 1 },
				{ id: 2, rate_date: '2026-11-07', currency: 'USD', rate: 1.25 },
			],
			undefined,
			'The newest "USD" rate is from "2026-11-07"',
		],
		[
			[
				{ id: 1, rate_date: '2026-11-12', currency: 'EUR', rate: 1 },
				{ id: 2, rate_date: '2026-11-12', currency: 'USD', rate: 1.25 },
			],
			null,
			'The checkout converted no other currency',
		],
	])('credits nothing it cannot convert, saying why: %#', async (
		storedRates,
		checkoutExchangeRateId,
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

		await database('subscription_exchange_rates').insert(storedRates);

		await expect(readResubscribeCredit(database, {
			creditTimeUnit: 'day',
			payerId: 'user-1',
			currency: 'EUR',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
			checkoutExchangeRateId,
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
			creditTimeUnit: 'day',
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

describe('selectCreditedRows', () => {
	test.each([
		[
			true,
			'select "subscriptions"."id", "subscription_plans"."name" as "plan_name",'
				+ ' "subscription_plans"."currency" as "plan_currency",'
				+ ' "subscriptions"."current_period_start",'
				+ ' "subscriptions"."current_period_end"'
				+ ' from "subscriptions" inner join "subscription_plans"'
				+ ' on "subscription_plans"."id" = "subscriptions"."plan"'
				+ ' where "subscriptions"."payer" = $1'
				+ ' and "subscriptions"."provider_subscription_id" is not null'
				+ ' and "subscriptions"."current_period_start" is not null'
				+ ' and "subscriptions"."current_period_end" > $2'
				+ ' and ("subscriptions"."status" = $3'
				+ ' or "subscriptions"."cancel_at_period_end" = $4)'
				+ ' and not exists (select "resuming"."id"'
				+ ' from "subscriptions" as "resuming"'
				+ ' where "resuming"."continues" = "subscriptions"."id")'
				+ ' order by "subscriptions"."id" asc'
				+ ' for update of "subscriptions"',
		],
		[
			false,
			'select "subscriptions"."id", "subscription_plans"."name" as "plan_name",'
				+ ' "subscription_plans"."currency" as "plan_currency",'
				+ ' "subscriptions"."current_period_start",'
				+ ' "subscriptions"."current_period_end"'
				+ ' from "subscriptions" inner join "subscription_plans"'
				+ ' on "subscription_plans"."id" = "subscriptions"."plan"'
				+ ' where "subscriptions"."payer" = $1'
				+ ' and "subscriptions"."provider_subscription_id" is not null'
				+ ' and "subscriptions"."current_period_start" is not null'
				+ ' and "subscriptions"."current_period_end" > $2'
				+ ' and ("subscriptions"."status" = $3'
				+ ' or "subscriptions"."cancel_at_period_end" = $4)'
				+ ' and not exists (select "resuming"."id"'
				+ ' from "subscriptions" as "resuming"'
				+ ' where "resuming"."continues" = "subscriptions"."id")'
				+ ' order by "subscriptions"."id" asc',
		],
	])(oneLine`
		locks the credited rows on postgres for lockCreditedRows %j, so a second
		checkout waits for the first's credit rows
	`, (lockCreditedRows, creditedSql) => {
		expect(selectCreditedRows(knex({ client: 'pg' }), {
			payerId: 'user-1',
			creditedAt: new Date('2026-11-13T00:00:00Z'),
			lockCreditedRows,
		})
			.toSQL()
			.toNative())
			.toEqual({
				sql: creditedSql,
				bindings: [
					'user-1',
					new Date('2026-11-13T00:00:00Z'),
					'canceled',
					true,
				],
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
