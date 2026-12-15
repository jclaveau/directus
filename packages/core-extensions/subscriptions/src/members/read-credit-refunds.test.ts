import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from '../migrations/add-checkout-columns.js';
import { addCreditColumns } from '../migrations/add-credit-columns.js';
import { createInvoicesTable } from '../migrations/create-invoices-table.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import type { SubscriptionProvider } from '../providers/types.js';
import { readCreditRefunds } from './read-credit-refunds.js';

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

	await database('subscription_plans').insert({
		code: 'old',
		name: 'Old',
		policy: 'policy-1',
		amount: 10,
		currency: 'EUR',
		interval: '{"months":1}',
	});

	await database('subscriptions').insert([
		{
			plan: 1,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
			payer: 'user-1',
			provider: 'mollie',
			provider_subscription_id: 'sub_1',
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
			provider: 'stripe',
			provider_subscription_id: 'sub_2',
			status: 'active',
			cancel_at_period_end: false,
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
			subscription: 1,
			provider: 'mollie',
			provider_reference: 'tr_2',
			status: 'paid',
			amount: 2,
			currency: 'EUR',
			date_issued: new Date('2026-11-10T00:00:00Z'),
			date_updated: new Date('2026-11-10T00:00:00Z'),
		},
		{
			subscription: 1,
			provider: 'mollie',
			provider_reference: 'tr_0',
			status: 'paid',
			amount: 10,
			currency: 'EUR',
			date_issued: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		},
		{
			subscription: 1,
			provider: 'mollie',
			provider_reference: 'tr_3',
			status: 'failed',
			amount: 10,
			currency: 'EUR',
			date_issued: new Date('2026-11-11T00:00:00Z'),
			date_updated: new Date('2026-11-11T00:00:00Z'),
		},
		{
			subscription: 2,
			provider: 'stripe',
			provider_reference: 'in_1',
			status: 'paid',
			amount: 10,
			currency: 'EUR',
			date_issued: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
		},
	]);
});

afterEach(async () => {
	await database.destroy();
});

test('sums the refunds of the paid invoices of each credited period', async () => {
	const readRefundedCents = vi.fn()
		.mockResolvedValueOnce(1000)
		.mockResolvedValueOnce(150);

	await expect(readCreditRefunds(database, {
		enabledProviders: new Map([
			['mollie', { readRefundedCents } as unknown as SubscriptionProvider],
		]),
		payerId: 'user-1',
		creditedAt: new Date('2026-11-13T00:00:00Z'),
		logger: { warn: vi.fn() },
	})).resolves.toEqual(new Map([[1, { refundedCents: 1150 }]]));

	expect(readRefundedCents.mock.calls).toEqual([['tr_1'], ['tr_2']]);
});

test('counts the invoices of a disabled provider as not refunded', async () => {
	const warnLogged = vi.fn();

	await expect(readCreditRefunds(database, {
		enabledProviders: new Map(),
		payerId: 'user-1',
		creditedAt: new Date('2026-11-13T00:00:00Z'),
		logger: { warn: warnLogged },
	})).resolves.toEqual(new Map([[1, { refundedCents: 0 }]]));

	expect(warnLogged.mock.calls).toEqual([[
		'The provider "mollie" is not enabled: the paid invoices of subscription 1'
		+ ' count as not refunded',
	]]);
});

test('rethrows a provider that fails to read a refund', async () => {
	await expect(readCreditRefunds(database, {
		enabledProviders: new Map([
			['mollie', {
				readRefundedCents: vi.fn()
					.mockRejectedValue(new Error('Mollie is down')),
			} as unknown as SubscriptionProvider],
		]),
		payerId: 'user-1',
		creditedAt: new Date('2026-11-13T00:00:00Z'),
		logger: { warn: vi.fn() },
	})).rejects.toThrow(new Error('Mollie is down'));
});
