import { InvalidPayloadError } from '@directus/errors';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { addCheckoutColumns } from '../migrations/add-checkout-columns.js';
import {
	addExclusiveGroupTable,
} from '../migrations/add-exclusive-group-table.js';
import { addExclusiveGroups } from '../migrations/add-exclusive-groups.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import {
	requireSubscriptionExclusiveGroups,
} from '../migrations/require-subscription-exclusive-groups.js';
import {
	copyJoinedExclusiveGroup,
	fillExclusiveGroupCopy,
} from './exclusive-group-copy.js';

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
	await requireSubscriptionExclusiveGroups.config.up(database);
	await addExclusiveGroupTable.config.up(database);

	await database('subscription_exclusive_groups').insert({ name: 'Team' });

	await database('subscription_plans').insert([
		{
			code: 'solo',
			exclusive_group: null,
			name: 'Solo',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		},
		{
			code: 'pro',
			exclusive_group: 1,
			name: 'Pro',
			policy: 'policy-1',
			amount: 20,
			currency: 'EUR',
			interval: '{"months":1}',
		},
	]);
});

afterEach(async () => {
	await database.destroy();
});

describe('fillExclusiveGroupCopy', () => {
	test('fills an absent copy with the group of the plan', async () => {
		expect(await fillExclusiveGroupCopy([
			{ data: { plan: 2, payer: 'user-1' } },
			{ data: { plan: 1, payer: 'user-1' } },
			null,
			{ key: 5 },
		], database)).toEqual([
			{ data: { plan: 2, payer: 'user-1', exclusive_group_copy: 1 } },
			{ data: { plan: 1, payer: 'user-1', exclusive_group_copy: null } },
			null,
			{ key: 5 },
		]);
	});

	test('passes a copy equal to the group of the plan', async () => {
		expect(await fillExclusiveGroupCopy([
			{ data: { plan: '2', exclusive_group_copy: '1' } },
			{ data: { plan: 1, exclusive_group_copy: null } },
		], database)).toEqual([
			{ data: { plan: '2', exclusive_group_copy: '1' } },
			{ data: { plan: 1, exclusive_group_copy: null } },
		]);
	});

	test.each([
		[2, null, '"exclusive_group_copy" copies the group of plan 2: 1, not null'],
		[2, 3, '"exclusive_group_copy" copies the group of plan 2: 1, not 3'],
		[1, 1, '"exclusive_group_copy" copies the group of plan 1: null, not 1'],
	])('refuses plan %j with copy %j', async (planKey, givenCopy, reason) => {
		await expect(fillExclusiveGroupCopy([
			{ data: { plan: planKey, exclusive_group_copy: givenCopy } },
		], database)).rejects.toThrow(new InvalidPayloadError({ reason }));
	});

	test('refuses a plan not named by its id', async () => {
		await expect(fillExclusiveGroupCopy([
			{ data: { plan: { code: 'pro' } } },
		], database)).rejects.toThrow(new InvalidPayloadError({
			reason: 'A subscription names its plan by id, not {"code":"pro"}',
		}));
	});

	test('leaves an unknown or absent plan to the database', async () => {
		expect(await fillExclusiveGroupCopy([
			{ data: { plan: 9 } },
			{ data: { payer: 'user-1' } },
		], database)).toEqual([
			{ data: { plan: 9 } },
			{ data: { payer: 'user-1' } },
		]);
	});
});

describe('copyJoinedExclusiveGroup', () => {
	beforeEach(async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				exclusive_group_copy: null,
				provider: 'stripe',
				payer: 'user-1',
				status: 'active',
				date_created: '2026-11-01',
				date_updated: '2026-11-01',
				cancel_at_period_end: false,
			},
			{
				plan: 2,
				exclusive_group_copy: 1,
				provider: 'stripe',
				payer: 'user-2',
				status: 'active',
				date_created: '2026-11-01',
				date_updated: '2026-11-01',
				cancel_at_period_end: false,
			},
			{
				plan: 1,
				exclusive_group_copy: null,
				provider: 'stripe',
				payer: 'user-3',
				status: 'canceled',
				date_created: '2026-11-01',
				date_updated: '2026-11-01',
				cancel_at_period_end: false,
			},
		]);
	});

	test('moves a plan in no group first, then its copies', async () => {
		const updateItems = vi.fn();

		expect(await copyJoinedExclusiveGroup([
			{ data: { exclusive_group: 1 }, keys: [1, 2] },
		], database, updateItems)).toEqual([
			{ data: { exclusive_group: 1 }, keys: [1, 2] },
		]);

		expect(updateItems.mock.calls).toEqual([
			['subscription_plans', [1], { exclusive_group: 1 }],
			['subscriptions', [1, 3], { exclusive_group_copy: 1 }],
		]);
	});

	test('moves a plan with no subscription alone', async () => {
		await database('subscription_plans').insert({
			code: 'max',
			exclusive_group: null,
			name: 'Max',
			policy: 'policy-1',
			amount: 30,
			currency: 'EUR',
			interval: '{"months":1}',
		});

		const updateItems = vi.fn();

		await copyJoinedExclusiveGroup([
			{ data: { exclusive_group: 1 }, keys: [3] },
		], database, updateItems);

		expect(updateItems.mock.calls).toEqual([
			['subscription_plans', [3], { exclusive_group: 1 }],
		]);
	});

	test('leaves a group to group move to the FK cascade', async () => {
		const updateItems = vi.fn();

		await copyJoinedExclusiveGroup([
			{ data: { exclusive_group: 2 }, keys: [2] },
			{ data: { exclusive_group: null }, keys: [1, 2] },
			{ data: { name: 'Solo' }, keys: [1] },
			{ key: 1 },
		], database, updateItems);

		expect(updateItems).not.toHaveBeenCalled();
	});

	test('refuses a group not named by its id', async () => {
		await expect(copyJoinedExclusiveGroup([
			{ data: { exclusive_group: { name: 'Gamers' } }, keys: [1] },
		], database, vi.fn())).rejects.toThrow(new InvalidPayloadError({
			reason: 'A plan names its exclusive group by id, not {"name":"Gamers"}',
		}));
	});
});
