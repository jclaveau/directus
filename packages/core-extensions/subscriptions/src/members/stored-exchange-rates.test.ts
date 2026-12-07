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
import {
	isEcbRateDayStale,
	readEcbRatesOfRow,
	readNewestEcbRates,
	storeEcbRates,
	sweepExchangeRates,
	syncExchangeRates,
} from './stored-exchange-rates.js';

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
});

afterEach(async () => {
	await database.destroy();
});

describe('storeEcbRates', () => {
	test('upserts the day\'s rates on their day and currency', async () => {
		await storeEcbRates(database, {
			rateDate: '2026-12-04',
			eurRates: { EUR: 1, USD: 1.25 },
		});

		await expect(storeEcbRates(database, {
			rateDate: '2026-12-04',
			eurRates: { EUR: 1, USD: 1.3 },
		})).resolves.toBe(2);

		await expect(database('subscription_exchange_rates').select())
			.resolves.toEqual([
				{ id: 1, rate_date: '2026-12-04', currency: 'EUR', rate: 1 },
				{ id: 2, rate_date: '2026-12-04', currency: 'USD', rate: 1.3 },
			]);
	});
});

describe('sweepExchangeRates', () => {
	test(
		'deletes the old replaced days no event nor checkout points at',
		async () => {
			await database('subscription_exchange_rates').insert([
				{ id: 1, rate_date: '2026-11-20', currency: 'EUR', rate: 1 },
				{ id: 2, rate_date: '2026-11-20', currency: 'USD', rate: 1.2 },
				{ id: 3, rate_date: '2026-11-20', currency: 'GBP', rate: 0.8 },
				{ id: 4, rate_date: '2026-11-21', currency: 'EUR', rate: 1 },
				{ id: 5, rate_date: '2026-11-21', currency: 'USD', rate: 1.21 },
				{ id: 6, rate_date: '2026-11-21', currency: 'GBP', rate: 0.81 },
				{ id: 7, rate_date: '2026-11-24', currency: 'EUR', rate: 1 },
				{ id: 8, rate_date: '2026-11-24', currency: 'USD', rate: 1.22 },
				{ id: 9, rate_date: '2026-11-24', currency: 'GBP', rate: 0.82 },
				{ id: 10, rate_date: '2026-11-25', currency: 'JPY', rate: 160 },
				{ id: 11, rate_date: '2026-11-29', currency: 'EUR', rate: 1 },
				{ id: 12, rate_date: '2026-11-30', currency: 'EUR', rate: 1 },
				{ id: 13, rate_date: '2026-11-30', currency: 'USD', rate: 1.23 },
				{ id: 14, rate_date: '2026-11-30', currency: 'GBP', rate: 0.83 },
			]);

			await database('subscription_plans').insert({
				code: 'pro',
				name: 'Pro',
				policy: 'policy-1',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
			});

			await database('subscriptions').insert([
				{
					plan: 1,
					date_created: new Date('2026-11-01T00:00:00Z'),
					date_updated: new Date('2026-11-01T00:00:00Z'),
					provider: 'stripe',
					status: 'canceled',
					cancel_at_period_end: true,
				},
				{
					plan: 1,
					date_created: new Date('2026-11-21T00:00:00Z'),
					date_updated: new Date('2026-11-21T00:00:00Z'),
					provider: 'stripe',
					status: 'pending',
					cancel_at_period_end: false,
				},
			]);

			await database('subscription_credits').insert({
				subscription: 2,
				credited_subscription: 1,
				amount: '1.00',
				exchange_rate: 5,
			});

			await database('subscription_events').insert({
				subscription: 1,
				status: 'canceled',
				cancel_at_period_end: true,
				source: 'credit_applied',
				amount: '1.00',
				exchange_rate: 1,
				date_created: new Date('2026-11-20T00:00:00Z'),
			});

			await expect(sweepExchangeRates(
				database,
				new Date('2026-12-04T15:00:00Z'),
			)).resolves.toBe(3);

			await expect(database('subscription_exchange_rates')
				.orderBy('id')
				.pluck('id'))
				.resolves.toEqual([1, 2, 3, 4, 5, 6, 10, 11, 12, 13, 14]);
		},
	);
});

describe('readNewestEcbRates', () => {
	test('reads the rates of the newest stored day', async () => {
		await database('subscription_exchange_rates').insert([
			{ id: 1, rate_date: '2026-11-11', currency: 'EUR', rate: 1 },
			{ id: 2, rate_date: '2026-11-11', currency: 'USD', rate: 1.5 },
			{ id: 3, rate_date: '2026-11-12', currency: 'EUR', rate: 1 },
			{ id: 4, rate_date: '2026-11-12', currency: 'USD', rate: 1.25 },
		]);

		await expect(readNewestEcbRates(database)).resolves.toEqual({
			rateDate: '2026-11-12',
			eurRates: { EUR: 1, USD: 1.25 },
			rateIds: { EUR: 3, USD: 4 },
		});
	});

	test('reads nothing while no rate is stored', async () => {
		await expect(readNewestEcbRates(database)).resolves.toBe(null);
	});
});

describe('readEcbRatesOfRow', () => {
	test('reads the rates of the day the row belongs to', async () => {
		await database('subscription_exchange_rates').insert([
			{ id: 1, rate_date: '2026-11-11', currency: 'EUR', rate: 1 },
			{ id: 2, rate_date: '2026-11-11', currency: 'USD', rate: 1.5 },
			{ id: 3, rate_date: '2026-11-12', currency: 'EUR', rate: 1 },
		]);

		await expect(readEcbRatesOfRow(database, 1)).resolves.toEqual({
			rateDate: '2026-11-11',
			eurRates: { EUR: 1, USD: 1.5 },
			rateIds: { EUR: 1, USD: 2 },
		});
	});

	test('refuses a row that does not exist', async () => {
		await expect(readEcbRatesOfRow(database, 99))
			.rejects.toThrow(new Error('The exchange rate 99 does not exist'));
	});
});

describe('isEcbRateDayStale', () => {
	test.each([
		['2026-11-08', false],
		['2026-11-07', true],
	])('reads %j as stale on 2026-11-13: %j', (rateDate, isStale) => {
		expect(isEcbRateDayStale(rateDate, new Date('2026-11-13T00:00:00Z')))
			.toBe(isStale);
	});
});

describe('syncExchangeRates', () => {
	test('stores the ECB\'s day then sweeps', async () => {
		const logger = { error: vi.fn() };

		await database('subscription_exchange_rates').insert([
			{ id: 1, rate_date: '2026-11-20', currency: 'EUR', rate: 1 },
		]);

		await syncExchangeRates({
			database,
			fetchRatesXml: vi.fn().mockResolvedValue(
				'<Cube time=\'2026-12-04\'><Cube currency=\'USD\' rate=\'1.25\'/>',
			),
			syncedAt: new Date('2026-12-04T15:00:00Z'),
			logger,
		});

		expect({
			storedRows: await database('subscription_exchange_rates').select(),
			loggedErrors: logger.error.mock.calls,
		}).toEqual({
			storedRows: [
				{ id: 2, rate_date: '2026-12-04', currency: 'EUR', rate: 1 },
				{ id: 3, rate_date: '2026-12-04', currency: 'USD', rate: 1.25 },
			],
			loggedErrors: [],
		});
	});

	test('logs a failed fetch, and sweeps all the same', async () => {
		const logger = { error: vi.fn() };

		await database('subscription_exchange_rates').insert([
			{ id: 1, rate_date: '2026-11-20', currency: 'EUR', rate: 1 },
			{ id: 2, rate_date: '2026-11-21', currency: 'EUR', rate: 1 },
		]);

		await syncExchangeRates({
			database,
			fetchRatesXml: vi.fn().mockRejectedValue(new Error('socket hang up')),
			syncedAt: new Date('2026-12-04T15:00:00Z'),
			logger,
		});

		expect({
			storedRows: await database('subscription_exchange_rates').select(),
			loggedErrors: logger.error.mock.calls,
		}).toEqual({
			storedRows: [
				{ id: 2, rate_date: '2026-11-21', currency: 'EUR', rate: 1 },
			],
			loggedErrors: [
				[
					'The ECB exchange rates could not be stored, tried again next hour:'
					+ ' "socket hang up"',
				],
			],
		});
	});

	test('logs a refused store and a refused sweep, throwing neither', async () => {
		const logger = { error: vi.fn() };

		await database.destroy();

		await syncExchangeRates({
			database,
			fetchRatesXml: vi.fn().mockResolvedValue(
				'<Cube time=\'2026-12-04\'><Cube currency=\'USD\' rate=\'1.25\'/>',
			),
			syncedAt: new Date('2026-12-04T15:00:00Z'),
			logger,
		});

		expect(logger.error.mock.calls).toEqual([
			[
				'The ECB exchange rates could not be stored, tried again next hour:'
				+ ' "Unable to acquire a connection"',
			],
			[
				'The exchange rates sweep was refused, tried again next hour:'
				+ ' "Unable to acquire a connection"',
			],
		]);
	});
});
