import { InvalidPayloadError } from '@directus/errors';
import { oneLine } from '@directus/utils';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from '../migrations/add-checkout-columns.js';
import {
	addExclusiveGroupTable,
} from '../migrations/add-exclusive-group-table.js';
import { addExclusiveGroups } from '../migrations/add-exclusive-groups.js';
import {
	addPendingCheckoutIndex,
} from '../migrations/add-pending-checkout-index.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import {
	createPendingSubscription,
	readInsertedId,
} from './create-pending-subscription.js';
import { refuseSecondRunningRow } from './refuse-running-row.js';

vi.mock('./refuse-running-row.js', async (importOriginal) => {
	const actualModule = await importOriginal<
		typeof import('./refuse-running-row.js')
	>();

	return {
		refuseSecondRunningRow: vi.fn(actualModule.refuseSecondRunningRow),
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

	await createSubscriptionTables.config.up(database);
	await addCheckoutColumns.config.up(database);
	await addExclusiveGroups.config.up(database);
	await addExclusiveGroupTable.config.up(database);
	vi.useFakeTimers({ now: new Date('2026-11-05T00:00:00Z'), toFake: ['Date'] });
});

afterEach(async () => {
	vi.useRealTimers();
	await database.destroy();
});

describe('createPendingSubscription', () => {
	test('stores a pending row of an active plan', async () => {
		await database('subscription_plans').insert({
			code: 'monthly',
			name: 'Monthly',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		});

		expect(await createPendingSubscription(
			database,
			{ plan: 1, provider: 'stripe' },
		)).toBe(1);

		expect(await database('subscriptions')).toEqual([{
			id: 1,
			plan: 1,
			continues: null,
			provider: 'stripe',
			provider_customer_id: null,
			provider_subscription_id: null,
			status: 'pending',
			current_period_end: null,
			cancel_at_period_end: 0,
			user_updated: null,
			date_created: 1_793_836_800_000,
			date_updated: 1_793_836_800_000,
			payer: null,
			custom_amount: null,
			billing_mismatch: null,
			exclusive_group_copy: null,
		}]);
	});

	test('refuses a plan that does not exist', async () => {
		await expect(createPendingSubscription(
			database,
			{ plan: 9, provider: 'stripe' },
		)).rejects.toThrow(new InvalidPayloadError({
			reason: 'Plan 9 does not exist',
		}));
	});

	test.each(['subscriptions-locked', 'archived'])(
		'refuses a %s plan',
		async (planStatus) => {
			await database('subscription_plans').insert({
				code: 'monthly',
				name: 'Monthly',
				policy: 'policy-1',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
				status: planStatus,
			});

			await expect(createPendingSubscription(
				database,
				{ plan: 1, provider: 'stripe' },
			)).rejects.toThrow(new InvalidPayloadError({
				reason: `Plan "monthly" is "${planStatus}",`
					+ ' it sells no new subscription',
			}));

			expect(await database('subscriptions')).toEqual([]);
		},
	);
});

describe('createPendingSubscription in an exclusive group', () => {
	beforeEach(async () => {
		await database('subscription_exclusive_groups').insert({ name: 'student' });
	});

	test('refuses a payer running a subscription of the group', async () => {
		await database('subscription_plans').insert({
			code: 'monthly',
			exclusive_group: 1,
			name: 'Monthly',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		});

		await database('subscriptions').insert({
			plan: 1,
			exclusive_group_copy: 1,
			provider: 'mollie',
			payer: 'user-1',
			status: 'past_due',
			date_created: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
			cancel_at_period_end: false,
		});

		await expect(createPendingSubscription(database, {
			plan: 1,
			provider: 'stripe',
			checkoutColumns: { payer: 'user-1', custom_amount: null },
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Subscription 1 of the payer already runs in exclusive group'
				+ ' "student"',
		}));

		expect(await database('subscriptions').select('id')).toEqual([{ id: 1 }]);
	});

	test.each([
		['active', 'user-1', true],
		['canceled', 'user-1', false],
		['incomplete', 'user-1', false],
		['active', 'user-2', false],
	])(
		'stores a pending row beside a %s row of %s, ending: %s',
		async (otherStatus, otherPayer, isOtherEnding) => {
			await database('subscription_plans').insert({
				code: 'monthly',
				exclusive_group: 1,
				name: 'Monthly',
				policy: 'policy-1',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
			});

			await database('subscriptions').insert({
				plan: 1,
				exclusive_group_copy: 1,
				provider: 'mollie',
				payer: otherPayer,
				status: otherStatus,
				date_created: new Date('2026-11-01T00:00:00Z'),
				date_updated: new Date('2026-11-01T00:00:00Z'),
				cancel_at_period_end: isOtherEnding,
			});

			expect(await createPendingSubscription(database, {
				plan: 1,
				provider: 'stripe',
				checkoutColumns: { payer: 'user-1', custom_amount: null },
			})).toBe(2);

			expect(await database('subscriptions')
				.select('id', 'payer', 'exclusive_group_copy', 'status')
				.where('id', 2))
				.toEqual([{
					id: 2,
					payer: 'user-1',
					exclusive_group_copy: 1,
					status: 'pending',
				}]);
		},
	);

	test(oneLine`
		refuses a checkout whose concurrent one ran in the group past its
		first read
	`, async () => {
		await database('subscription_plans').insert({
			code: 'monthly',
			exclusive_group: 1,
			name: 'Monthly',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		});

		await database('subscriptions').insert({
			plan: 1,
			exclusive_group_copy: 1,
			provider: 'mollie',
			payer: 'user-1',
			status: 'pending',
			date_created: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
			cancel_at_period_end: false,
		});

		// The concurrent row commits after this checkout's first read.
		vi.mocked(refuseSecondRunningRow).mockResolvedValueOnce(undefined);

		await expect(createPendingSubscription(database, {
			plan: 1,
			provider: 'stripe',
			checkoutColumns: { payer: 'user-1', custom_amount: null },
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Subscription 1 of the payer already runs in exclusive group'
				+ ' "student"',
		}));

		expect(await database('subscriptions').select('id')).toEqual([{ id: 1 }]);
	});
});

describe('createPendingSubscription of a plan in no group', () => {
	test('refuses a payer running a subscription of the plan', async () => {
		await database('subscription_plans').insert({
			code: 'monthly',
			name: 'Monthly',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		});

		await database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			payer: 'user-1',
			status: 'active',
			date_created: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
			cancel_at_period_end: false,
		});

		await expect(createPendingSubscription(database, {
			plan: 1,
			provider: 'stripe',
			checkoutColumns: { payer: 'user-1', custom_amount: null },
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Subscription 1 of the payer already runs plan "monthly"',
		}));

		expect(await database('subscriptions').select('id')).toEqual([{ id: 1 }]);
	});

	test(oneLine`
		refuses a checkout whose concurrent one ran the plan past its first
		read
	`, async () => {
		await database('subscription_plans').insert({
			code: 'monthly',
			name: 'Monthly',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		});

		await database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			payer: 'user-1',
			status: 'pending',
			date_created: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
			cancel_at_period_end: false,
		});

		// The concurrent row commits after this checkout's first read.
		vi.mocked(refuseSecondRunningRow).mockResolvedValueOnce(undefined);

		await expect(createPendingSubscription(database, {
			plan: 1,
			provider: 'stripe',
			checkoutColumns: { payer: 'user-1', custom_amount: null },
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Subscription 1 of the payer already runs plan "monthly"',
		}));

		expect(await database('subscriptions').select('id')).toEqual([{ id: 1 }]);
	});

	test(oneLine`
		refuses a checkout of another plan whose concurrent one stored the
		payer's pending row past its first read
	`, async () => {
		await addPendingCheckoutIndex.config.up(database);

		await database('subscription_plans').insert([
			{
				code: 'monthly',
				name: 'Monthly',
				policy: 'policy-1',
				amount: 10,
				currency: 'EUR',
				interval: '{"months":1}',
			},
			{
				code: 'yearly',
				name: 'Yearly',
				policy: 'policy-1',
				amount: 100,
				currency: 'EUR',
				interval: '{"months":12}',
			},
		]);

		await database('subscriptions').insert({
			plan: 1,
			provider: 'stripe',
			payer: 'user-1',
			status: 'pending',
			date_created: new Date('2026-11-01T00:00:00Z'),
			date_updated: new Date('2026-11-01T00:00:00Z'),
			cancel_at_period_end: false,
		});

		await expect(createPendingSubscription(database, {
			plan: 2,
			provider: 'stripe',
			checkoutColumns: { payer: 'user-1', custom_amount: null },
		})).rejects.toThrow(new InvalidPayloadError({
			reason: 'Checkout of subscription 1 is already in progress: pay it, or'
				+ ' check out again to replace it',
		}));

		expect(await database('subscriptions').select('id')).toEqual([{ id: 1 }]);
	});
});

describe('readInsertedId', () => {
	test.each([
		[{ id: 3 }, 3],
		[3, 3],
	])('reads %j as %j', (insertedRow, expectedId) => {
		expect(readInsertedId(insertedRow)).toBe(expectedId);
	});
});
