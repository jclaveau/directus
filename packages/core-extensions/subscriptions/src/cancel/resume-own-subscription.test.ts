import { oneLine } from '@directus/utils';
import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from '../migrations/add-checkout-columns.js';
import {
	addExclusiveGroupTable,
} from '../migrations/add-exclusive-group-table.js';
import { addExclusiveGroups } from '../migrations/add-exclusive-groups.js';
import {
	ArchivedPlanResumeError,
	CreditTakenResumeError,
	NoSubscriptionToResumeError,
	SeveralSubscriptionsToResumeError,
} from '../errors.js';
import { createCreditsTable } from '../migrations/create-credits-table.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import type { SubscriptionProvider } from '../providers/types.js';
import { resumeOwnSubscription } from './resume-own-subscription.js';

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
	await createCreditsTable.config.up(database);
	await addCheckoutColumns.config.up(database);
	await addExclusiveGroups.config.up(database);
	await addExclusiveGroupTable.config.up(database);

	vi.useFakeTimers({ now: new Date('2026-11-05T00:00:00Z'), toFake: ['Date'] });

	await database('subscription_plans').insert({
		code: 'monthly',
		name: 'Monthly',
		policy: 'policy-1',
		amount: 10,
		currency: 'EUR',
		interval: '{"months":1}',
	});
});

afterEach(async () => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	await database.destroy();
});

describe('resumeOwnSubscription', () => {
	test(oneLine`
		queues the sync of the new Mollie subscription, leaving the canceled row,
		and records who asked
	`, async () => {
		await database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			provider_customer_id: 'cst_1',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			current_period_end: new Date('2026-12-01T00:00:00Z'),
			cancel_at_period_end: true,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		});

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		const resumeCancel = vi.fn().mockResolvedValue({
			resourceId: 'cst_1/sub_2',
			isNewSubscription: true,
		});

		await resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		});

		expect(resumeCancel).toHaveBeenCalledWith({
			subscriptionId: 'sub_1',
			customerId: 'cst_1',
			periodEnd: new Date('2026-12-01T00:00:00Z'),
		});

		expect(await database('subscription_sync_queue')
			.select('provider', 'resource_id', 'pending'))
			.toEqual([{ provider: 'mollie', resource_id: 'cst_1/sub_2', pending: 1 }]);

		expect(await database('subscriptions')
			.select('cancel_at_period_end', 'user_updated', 'date_updated'))
			.toEqual([{
				cancel_at_period_end: 1,
				user_updated: null,
				date_updated: 1_790_812_800_000,
			}]);

		expect(await database('subscription_events')).toEqual([{
			id: 1,
			subscription: 1,
			status: 'canceled',
			current_period_end: 1_796_083_200_000,
			cancel_at_period_end: 1,
			source: 'user',
			user: 'user-1',
			payload: null,
			date_created: 1_793_836_800_000,
		}]);
	});

	test(oneLine`
		clears the cancel of a Stripe subscription and records who asked
	`, async () => {
		await database('subscriptions').insert({
			plan: 1,
			provider: 'stripe',
			provider_customer_id: 'cus_1',
			provider_subscription_id: 'sub_1',
			status: 'active',
			current_period_end: new Date('2026-12-01T00:00:00Z'),
			cancel_at_period_end: true,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		});

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		// Same order as the sync worker, or the two deadlock on postgres.
		await database.raw(`
			CREATE TRIGGER queue_row_first BEFORE UPDATE ON subscriptions
			WHEN NOT EXISTS (SELECT 1 FROM subscription_sync_queue)
			BEGIN SELECT RAISE(ABORT, 'subscription updated before the queue'); END
		`);

		await resumeOwnSubscription({
			database,
			enabledProviders: new Map([[
				'stripe',
				{
					resumeCancel: vi.fn().mockResolvedValue({
						resourceId: 'sub_1',
						isNewSubscription: false,
					}),
				} as unknown as SubscriptionProvider,
			]]),
			userId: 'user-1',
		});

		expect(await database('subscription_sync_queue')
			.select('provider', 'resource_id', 'pending'))
			.toEqual([{ provider: 'stripe', resource_id: 'sub_1', pending: 1 }]);

		expect(await database('subscriptions')
			.select('cancel_at_period_end', 'user_updated', 'date_updated'))
			.toEqual([{
				cancel_at_period_end: 0,
				user_updated: 'user-1',
				date_updated: 1_793_836_800_000,
			}]);

		expect(await database('subscription_events')).toEqual([{
			id: 1,
			subscription: 1,
			status: 'active',
			current_period_end: 1_796_083_200_000,
			cancel_at_period_end: 0,
			source: 'user',
			user: 'user-1',
			payload: null,
			date_created: 1_793_836_800_000,
		}]);
	});

	test('refuses an anonymous request', async () => {
		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map(),
			userId: null,
		})).rejects.toThrow(new ForbiddenError());
	});

	test('refuses a cancel whose paid period is over', async () => {
		await database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			provider_customer_id: 'cst_1',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			current_period_end: new Date('2026-11-05T00:00:00Z'),
			cancel_at_period_end: true,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		});

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map(),
			userId: 'user-1',
		})).rejects.toThrow(new NoSubscriptionToResumeError());
	});

	test('refuses a subscription that is not cancelling', async () => {
		await database('subscriptions').insert({
			plan: 1,
			provider: 'stripe',
			provider_customer_id: 'cus_1',
			provider_subscription_id: 'sub_1',
			status: 'active',
			current_period_end: new Date('2026-12-01T00:00:00Z'),
			cancel_at_period_end: false,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		});

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map(),
			userId: 'user-1',
		})).rejects.toThrow(new NoSubscriptionToResumeError());
	});

	test('refuses a Stripe subscription Stripe already canceled', async () => {
		await database('subscriptions').insert({
			plan: 1,
			provider: 'stripe',
			provider_customer_id: 'cus_1',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			current_period_end: new Date('2026-12-01T00:00:00Z'),
			cancel_at_period_end: true,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		});

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		const resumeCancel = vi.fn();

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['stripe', { resumeCancel } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		})).rejects.toThrow(new NoSubscriptionToResumeError());

		expect(resumeCancel).not.toHaveBeenCalled();
	});

	test('refuses a canceled subscription a stored one already resumes', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_2',
				status: 'active',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: false,
				continues: 1,
				date_created: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-01T00:00:00Z'),
			},
		]);

		await database('subscription_managers').insert([
			{ subscription: 1, user: 'user-1' },
			{ subscription: 2, user: 'user-1' },
		]);

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map(),
			userId: 'user-1',
		})).rejects.toThrow(new NoSubscriptionToResumeError());
	});

	test(oneLine`
		resumes a canceled row again at its own period end once its resume was
		canceled before its first charge
	`, async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_2',
				status: 'canceled',
				current_period_end: null,
				cancel_at_period_end: true,
				continues: 1,
				date_created: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-02T00:00:00Z'),
			},
		]);

		await database('subscription_managers').insert([
			{ subscription: 1, user: 'user-1' },
			{ subscription: 2, user: 'user-1' },
		]);

		const resumeCancel = vi.fn().mockResolvedValue({
			resourceId: 'cst_1/sub_3',
			isNewSubscription: true,
		});

		await resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		});

		expect(resumeCancel).toHaveBeenCalledWith({
			subscriptionId: 'sub_1',
			customerId: 'cst_1',
			periodEnd: new Date('2026-12-01T00:00:00Z'),
		});

		expect(await database('subscription_sync_queue')
			.select('provider', 'resource_id', 'pending'))
			.toEqual([{ provider: 'mollie', resource_id: 'cst_1/sub_3', pending: 1 }]);
	});

	test(oneLine`
		resumes a canceled resume once it was charged, not the row it resumes
	`, async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_2',
				status: 'canceled',
				current_period_end: new Date('2027-01-01T00:00:00Z'),
				cancel_at_period_end: true,
				continues: 1,
				date_created: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-02T00:00:00Z'),
			},
		]);

		await database('subscription_managers').insert([
			{ subscription: 1, user: 'user-1' },
			{ subscription: 2, user: 'user-1' },
		]);

		const resumeCancel = vi.fn().mockResolvedValue({
			resourceId: 'cst_1/sub_3',
			isNewSubscription: true,
		});

		await resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		});

		expect(resumeCancel).toHaveBeenCalledWith({
			subscriptionId: 'sub_2',
			customerId: 'cst_1',
			periodEnd: new Date('2027-01-01T00:00:00Z'),
		});
	});

	test('refuses a user with several canceled subscriptions', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_2',
				status: 'canceled',
				current_period_end: new Date('2026-12-02T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-02T00:00:00Z'),
				date_updated: new Date('2026-10-02T00:00:00Z'),
			},
		]);

		await database('subscription_managers').insert([
			{ subscription: 1, user: 'user-1' },
			{ subscription: 2, user: 'user-1' },
		]);

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map(),
			userId: 'user-1',
		})).rejects.toThrow(new SeveralSubscriptionsToResumeError({
			subscriptionCount: 2,
		}));
	});

	test('resumes the one canceled subscription the request names', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_2',
				status: 'canceled',
				current_period_end: new Date('2026-12-02T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-02T00:00:00Z'),
				date_updated: new Date('2026-10-02T00:00:00Z'),
			},
		]);

		await database('subscription_managers').insert([
			{ subscription: 1, user: 'user-1' },
			{ subscription: 2, user: 'user-1' },
		]);

		const resumeCancel = vi.fn().mockResolvedValue({
			resourceId: 'cst_1/sub_3',
			isNewSubscription: true,
		});

		await resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
			subscriptionId: 2,
		});

		expect(resumeCancel).toHaveBeenCalledWith({
			subscriptionId: 'sub_2',
			customerId: 'cst_1',
			periodEnd: new Date('2026-12-02T00:00:00Z'),
		});

		expect(await database('subscription_sync_queue')
			.select('provider', 'resource_id', 'pending'))
			.toEqual([{ provider: 'mollie', resource_id: 'cst_1/sub_3', pending: 1 }]);
	});

	test('refuses a subscription the user only benefits from', async () => {
		await database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			provider_customer_id: 'cst_1',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			current_period_end: new Date('2026-12-01T00:00:00Z'),
			cancel_at_period_end: true,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		});

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-2' });

		await database('subscription_beneficiaries')
			.insert({ subscription: 1, user: 'user-1', access: 'access-1' });

		const resumeCancel = vi.fn();

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		})).rejects.toThrow(new NoSubscriptionToResumeError());

		expect(resumeCancel).not.toHaveBeenCalled();
	});

	test('refuses a subscription of an archived plan', async () => {
		await database('subscription_plans')
			.where('id', 1)
			.update({ status: 'archived' });

		await database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			provider_customer_id: 'cst_1',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			current_period_end: new Date('2026-12-01T00:00:00Z'),
			cancel_at_period_end: true,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		});

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		const resumeCancel = vi.fn();

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		})).rejects.toThrow(new ArchivedPlanResumeError({ planCode: 'monthly' }));

		expect(resumeCancel).not.toHaveBeenCalled();
	});

	test(oneLine`
		expires the pending checkout taking its credit, closing its page, then
		resumes
	`, async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				payer: 'user-1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'stripe',
				provider_customer_id: 'cus_2',
				payer: 'user-1',
				status: 'pending',
				cancel_at_period_end: false,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
			},
		]);

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		await database('subscription_credits').insert({
			subscription: 2,
			credited_subscription: 1,
			amount: '8.67',
		});

		const resumeCancel = vi.fn().mockResolvedValue({
			resourceId: 'cst_1/sub_3',
			isNewSubscription: true,
		});

		const expireOpenCheckout = vi.fn().mockResolvedValue(undefined);

		await resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
				['stripe', { expireOpenCheckout } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		});

		expect(expireOpenCheckout).toHaveBeenCalledWith({
			directusSubscription: 2,
			customerId: 'cus_2',
			createdAt: new Date('2026-11-04T00:00:00Z'),
		});

		expect(resumeCancel).toHaveBeenCalledWith({
			subscriptionId: 'sub_1',
			customerId: 'cst_1',
			periodEnd: new Date('2026-12-01T00:00:00Z'),
		});

		expect(await database('subscriptions')
			.select('id', 'status', 'date_updated')
			.orderBy('id'))
			.toEqual([
				{ id: 1, status: 'canceled', date_updated: 1_790_812_800_000 },
				{ id: 2, status: 'expired', date_updated: 1_793_836_800_000 },
			]);

		expect(await database('subscription_credits')).toEqual([]);

		expect(await database('subscription_sync_queue')
			.select('provider', 'resource_id', 'pending'))
			.toEqual([{ provider: 'mollie', resource_id: 'cst_1/sub_3', pending: 1 }]);
	});

	test(oneLine`
		refuses while the paid page of the pending checkout taking its credit
		awaits its sync, and queues that sync
	`, async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				payer: 'user-1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'stripe',
				provider_customer_id: 'cus_2',
				payer: 'user-1',
				status: 'pending',
				cancel_at_period_end: false,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
			},
		]);

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		await database('subscription_credits').insert({
			subscription: 2,
			credited_subscription: 1,
			amount: '8.67',
		});

		const resumeCancel = vi.fn();

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
				['stripe', {
					expireOpenCheckout: vi.fn().mockResolvedValue({
						subscriptionId: 'sub_2',
						customerId: 'cus_2',
					}),
					composeResourceId: vi.fn().mockReturnValue('sub_2'),
				} as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		})).rejects.toThrow(new CreditTakenResumeError({
			takingId: 2,
			creditedId: 1,
		}));

		expect(resumeCancel).not.toHaveBeenCalled();

		expect(await database('subscriptions')
			.select('id', 'status', 'cancel_at_period_end')
			.orderBy('id'))
			.toEqual([
				{ id: 1, status: 'canceled', cancel_at_period_end: 1 },
				{ id: 2, status: 'pending', cancel_at_period_end: 0 },
			]);

		expect(await database('subscription_credits')
			.select('subscription', 'credited_subscription'))
			.toEqual([{ subscription: 2, credited_subscription: 1 }]);

		expect(await database('subscription_sync_queue')
			.select('provider', 'resource_id', 'pending'))
			.toEqual([{ provider: 'stripe', resource_id: 'sub_2', pending: 1 }]);
	});

	test(oneLine`
		leaves the page of the pending checkout open when the resume is refused
	`, async () => {
		await database('subscription_plans').insert({
			code: 'yearly',
			name: 'Yearly',
			policy: 'policy-1',
			amount: 100,
			currency: 'EUR',
			interval: '{"years":1}',
		});

		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				payer: 'user-1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 2,
				provider: 'stripe',
				provider_customer_id: 'cus_2',
				payer: 'user-1',
				status: 'pending',
				cancel_at_period_end: false,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'stripe',
				provider_subscription_id: 'sub_3',
				payer: 'user-1',
				status: 'active',
				current_period_end: new Date('2026-12-04T00:00:00Z'),
				cancel_at_period_end: false,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
			},
		]);

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		await database('subscription_credits').insert({
			subscription: 2,
			credited_subscription: 1,
			amount: '8.67',
		});

		const expireOpenCheckout = vi.fn();

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel: vi.fn() } as unknown as SubscriptionProvider],
				['stripe', { expireOpenCheckout } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Subscription 3 of the payer already runs plan "monthly"',
		}));

		expect(expireOpenCheckout).not.toHaveBeenCalled();

		expect(await database('subscriptions')
			.select('id', 'status')
			.orderBy('id'))
			.toEqual([
				{ id: 1, status: 'canceled' },
				{ id: 2, status: 'pending' },
				{ id: 3, status: 'active' },
			]);
	});

	test(oneLine`
		refuses a subscription whose credit a paid row awaiting its sync takes
	`, async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'stripe',
				provider_subscription_id: 'sub_2',
				status: 'pending',
				cancel_at_period_end: false,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
			},
		]);

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		await database('subscription_credits').insert({
			subscription: 2,
			credited_subscription: 1,
			amount: '8.67',
		});

		const resumeCancel = vi.fn();
		const expireOpenCheckout = vi.fn();

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
				['stripe', { expireOpenCheckout } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		})).rejects.toThrow(new CreditTakenResumeError({
			takingId: 2,
			creditedId: 1,
		}));

		expect(resumeCancel).not.toHaveBeenCalled();
		expect(expireOpenCheckout).not.toHaveBeenCalled();
	});

	test('refuses a subscription whose plan the payer runs again', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				payer: 'user-1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				provider: 'stripe',
				provider_subscription_id: 'sub_2',
				payer: 'user-1',
				status: 'active',
				current_period_end: new Date('2026-12-04T00:00:00Z'),
				cancel_at_period_end: false,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
			},
		]);

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		const resumeCancel = vi.fn();

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Subscription 2 of the payer already runs plan "monthly"',
		}));

		expect(resumeCancel).not.toHaveBeenCalled();
	});

	test('refuses a subscription whose group the payer runs again', async () => {
		await database('subscription_exclusive_groups').insert({ name: 'Team' });

		await database('subscription_plans')
			.where('id', 1)
			.update({ exclusive_group: 1 });

		await database('subscriptions').insert([
			{
				plan: 1,
				exclusive_group_copy: 1,
				provider: 'mollie',
				provider_customer_id: 'cst_1',
				provider_subscription_id: 'sub_1',
				payer: 'user-1',
				status: 'canceled',
				current_period_end: new Date('2026-12-01T00:00:00Z'),
				cancel_at_period_end: true,
				date_created: new Date('2026-10-01T00:00:00Z'),
				date_updated: new Date('2026-10-01T00:00:00Z'),
			},
			{
				plan: 1,
				exclusive_group_copy: 1,
				provider: 'stripe',
				provider_subscription_id: 'sub_2',
				payer: 'user-1',
				status: 'active',
				current_period_end: new Date('2026-12-04T00:00:00Z'),
				cancel_at_period_end: false,
				date_created: new Date('2026-11-04T00:00:00Z'),
				date_updated: new Date('2026-11-04T00:00:00Z'),
			},
		]);

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		const resumeCancel = vi.fn();

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map([
				['mollie', { resumeCancel } as unknown as SubscriptionProvider],
			]),
			userId: 'user-1',
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Subscription 2 of the payer already runs in exclusive group'
				+ ' "Team"',
		}));

		expect(resumeCancel).not.toHaveBeenCalled();
	});

	test('queues nothing when the provider refuses', async () => {
		await database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			provider_customer_id: 'cst_1',
			provider_subscription_id: 'sub_1',
			status: 'canceled',
			current_period_end: new Date('2026-12-01T00:00:00Z'),
			cancel_at_period_end: true,
			date_created: new Date('2026-10-01T00:00:00Z'),
			date_updated: new Date('2026-10-01T00:00:00Z'),
		});

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		await expect(resumeOwnSubscription({
			database,
			enabledProviders: new Map([[
				'mollie',
				{
					resumeCancel: vi.fn()
						.mockRejectedValue(new Error('Mollie is down')),
				} as unknown as SubscriptionProvider,
			]]),
			userId: 'user-1',
		})).rejects.toThrow(new Error('Mollie is down'));

		expect(await database('subscription_sync_queue')).toEqual([]);
	});
});
