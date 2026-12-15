import {
	ForbiddenError,
	InvalidPayloadError,
	ServiceUnavailableError,
} from '@directus/errors';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from '../migrations/add-checkout-columns.js';
import { addCreditColumns } from '../migrations/add-credit-columns.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import type { SubscriptionProvider } from '../providers/types.js';
import { confirmOwnCheckout } from './confirm-own-checkout.js';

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
	});

	await database('directus_users').insert([{ id: 'user-1' }, { id: 'user-2' }]);
	await createSubscriptionTables.config.up(database);
	await addCheckoutColumns.config.up(database);
	await addCreditColumns.config.up(database);
	vi.useFakeTimers({ now: new Date('2026-11-05T00:00:00Z'), toFake: ['Date'] });

	await database('subscription_plans').insert({
		code: 'monthly',
		name: 'Monthly',
		policy: 'policy-1',
		amount: 10,
		currency: 'EUR',
		interval: '{"months":1}',
	});

	await database('subscriptions').insert([
		{
			plan: 1,
			payer: 'user-1',
			provider: 'mollie',
			provider_customer_id: 'cst_1',
			status: 'pending',
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		},
		{
			plan: 1,
			payer: 'user-1',
			provider: 'mollie',
			provider_customer_id: 'cst_2',
			provider_subscription_id: 'sub_2',
			status: 'active',
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		},
	]);
});

afterEach(async () => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	await database.destroy();
});

describe('confirmOwnCheckout', () => {
	test('queues the lookup of a pending checkout, reading nothing', async () => {
		const findCheckoutPayment = vi.fn();

		await expect(confirmOwnCheckout({
			database,
			enabledProviders: new Map([
				['mollie', { findCheckoutPayment } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			subscriptionId: 1,
		})).resolves.toEqual({
			subscription: 1,
			status: 'pending',
			sync_queued: true,
		});

		expect(findCheckoutPayment).not.toHaveBeenCalled();

		expect(await database('subscription_sync_queue')).toEqual([{
			id: 1,
			provider: 'mollie',
			resource_id: 'checkout_1',
			pending: 1,
			attempts: 0,
			next_attempt_at: Date.parse('2026-11-05T00:00:00Z'),
			last_error: null,
		}]);
	});

	test('keeps the backoff of a lookup already queued', async () => {
		await database('subscription_sync_queue').insert({
			provider: 'mollie',
			resource_id: 'checkout_1',
			pending: true,
			attempts: 5,
			next_attempt_at: new Date('2099-01-01T00:00:00Z'),
			last_error: 'Checkout 1 has no paid payment yet',
		});

		await expect(confirmOwnCheckout({
			database,
			enabledProviders: new Map([
				['mollie', {
					findCheckoutPayment: vi.fn(),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			subscriptionId: 1,
		})).resolves.toEqual({
			subscription: 1,
			status: 'pending',
			sync_queued: true,
		});

		expect(await database('subscription_sync_queue')).toEqual([{
			id: 1,
			provider: 'mollie',
			resource_id: 'checkout_1',
			pending: 1,
			attempts: 5,
			next_attempt_at: Date.parse('2099-01-01T00:00:00Z'),
			last_error: 'Checkout 1 has no paid payment yet',
		}]);
	});

	test('queues nothing for a provider with no lookup', async () => {
		await expect(confirmOwnCheckout({
			database,
			enabledProviders: new Map([
				['mollie', {} as SubscriptionProvider],
			]),
			userId: 'user-1',
			subscriptionId: 1,
		})).resolves.toEqual({
			subscription: 1,
			status: 'pending',
			sync_queued: false,
		});

		expect(await database('subscription_sync_queue')).toEqual([]);
	});

	test('answers 503 for a disabled provider', async () => {
		await expect(confirmOwnCheckout({
			database,
			enabledProviders: new Map(),
			userId: 'user-1',
			subscriptionId: 1,
		})).rejects.toThrow(new ServiceUnavailableError({
			service: 'mollie',
			reason: 'The subscription provider is not enabled',
		}));

		expect(await database('subscription_sync_queue')).toEqual([]);
	});

	test('answers a started subscription without searching', async () => {
		const findCheckoutPayment = vi.fn();

		await expect(confirmOwnCheckout({
			database,
			enabledProviders: new Map([
				['mollie', { findCheckoutPayment } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			subscriptionId: 2,
		})).resolves.toEqual({
			subscription: 2,
			status: 'active',
			sync_queued: false,
		});

		expect(findCheckoutPayment).not.toHaveBeenCalled();
	});

	test('refuses another payer\'s subscription', async () => {
		await expect(confirmOwnCheckout({
			database,
			enabledProviders: new Map(),
			userId: 'user-2',
			subscriptionId: 1,
		})).rejects.toThrow(new ForbiddenError());
	});

	test('refuses nobody', async () => {
		await expect(confirmOwnCheckout({
			database,
			enabledProviders: new Map(),
			userId: null,
			subscriptionId: 1,
		})).rejects.toThrow(new ForbiddenError());
	});

	test('refuses a missing subscription id', async () => {
		await expect(confirmOwnCheckout({
			database,
			enabledProviders: new Map(),
			userId: 'user-1',
			subscriptionId: undefined,
		})).rejects.toThrow(new InvalidPayloadError({
			reason: '"subscription" is required',
		}));
	});
});
