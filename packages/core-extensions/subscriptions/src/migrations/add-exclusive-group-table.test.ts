import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { addCheckoutColumns } from './add-checkout-columns.js';
import { addExclusiveGroupTable } from './add-exclusive-group-table.js';
import { addExclusiveGroups } from './add-exclusive-groups.js';
import { createSubscriptionTables } from './create-subscription-tables.js';
import {
	requireSubscriptionExclusiveGroups,
} from './require-subscription-exclusive-groups.js';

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

	await database('subscription_plans').insert([
		{
			code: 'solo',
			exclusive_group: 'solo',
			name: 'Solo',
			policy: 'policy-1',
			amount: 10,
			currency: 'EUR',
			interval: '{"months":1}',
		},
		{
			code: 'pro',
			exclusive_group: 'team',
			name: 'Pro',
			policy: 'policy-1',
			amount: 20,
			currency: 'EUR',
			interval: '{"months":1}',
		},
		{
			code: 'max',
			exclusive_group: 'team',
			name: 'Max',
			policy: 'policy-1',
			amount: 30,
			currency: 'EUR',
			interval: '{"months":1}',
		},
		{
			code: 'odd',
			exclusive_group: 'other',
			name: 'Odd',
			policy: 'policy-1',
			amount: 40,
			currency: 'EUR',
			interval: '{"months":1}',
		},
	]);

	await database('subscriptions').insert([
		{
			plan: 1,
			exclusive_group: 'solo',
			provider: 'stripe',
			payer: 'user-1',
			status: 'active',
			date_created: '2026-11-01',
			date_updated: '2026-11-01',
			cancel_at_period_end: false,
		},
		{
			plan: 2,
			exclusive_group: 'team',
			provider: 'stripe',
			payer: 'user-1',
			status: 'active',
			date_created: '2026-11-01',
			date_updated: '2026-11-01',
			cancel_at_period_end: false,
		},
		{
			plan: 4,
			exclusive_group: 'other',
			provider: 'stripe',
			payer: 'user-2',
			status: 'active',
			date_created: '2026-11-01',
			date_updated: '2026-11-01',
			cancel_at_period_end: false,
		},
	]);
});

afterEach(async () => {
	await database.destroy();
});

describe('addExclusiveGroupTable', () => {
	test(
		'gives a group row to a group of 2 plans or not named as its plan',
		async () => {
			await addExclusiveGroupTable.config.up(database);

			expect(await database('subscription_exclusive_groups')).toEqual([
				{ id: 1, name: 'team' },
				{ id: 2, name: 'other' },
			]);

			expect(await database('subscription_plans')
				.select('id', 'code', 'exclusive_group'))
				.toEqual([
					{ id: 1, code: 'solo', exclusive_group: null },
					{ id: 2, code: 'pro', exclusive_group: 1 },
					{ id: 3, code: 'max', exclusive_group: 1 },
					{ id: 4, code: 'odd', exclusive_group: 2 },
				]);

			expect(await database('subscriptions')
				.select('id', 'plan', 'exclusive_group_copy'))
				.toEqual([
					{ id: 1, plan: 1, exclusive_group_copy: null },
					{ id: 2, plan: 2, exclusive_group_copy: 1 },
					{ id: 3, plan: 4, exclusive_group_copy: 2 },
				]);
		},
	);

	test('keys the copy to the plan, the plan to its group', async () => {
		await addExclusiveGroupTable.config.up(database);

		expect(await database.raw('PRAGMA foreign_key_list(\'subscriptions\')'))
			.toContainEqual({
				id: 0,
				seq: 1,
				table: 'subscription_plans',
				from: 'exclusive_group_copy',
				to: 'exclusive_group',
				on_update: 'CASCADE',
				on_delete: 'NO ACTION',
				match: 'NONE',
			});

		expect(await database.raw(
			'PRAGMA foreign_key_list(\'subscription_plans\')',
		)).toContainEqual({
			id: 0,
			seq: 0,
			table: 'subscription_exclusive_groups',
			from: 'exclusive_group',
			to: 'id',
			on_update: 'NO ACTION',
			on_delete: 'RESTRICT',
			match: 'NONE',
		});
	});

	test('refuses a second running row of a group', async () => {
		await addExclusiveGroupTable.config.up(database);

		await expect(database('subscriptions').insert({
			plan: 3,
			exclusive_group_copy: 1,
			provider: 'mollie',
			payer: 'user-1',
			status: 'pending',
			date_created: '2026-11-02',
			date_updated: '2026-11-02',
			cancel_at_period_end: false,
		})).rejects.toMatchObject({
			message: 'insert into `subscriptions` (`cancel_at_period_end`,'
				+ ' `date_created`, `date_updated`, `exclusive_group_copy`,'
				+ ' `payer`, `plan`, `provider`, `status`) values (false,'
				+ ' \'2026-11-02\', \'2026-11-02\', 1, \'user-1\', 3, \'mollie\','
				+ ' \'pending\') - SQLITE_CONSTRAINT: UNIQUE constraint failed:'
				+ ' subscriptions.payer, subscriptions.exclusive_group_copy',
		});
	});

	test('refuses a second running row of a plan in no group', async () => {
		await addExclusiveGroupTable.config.up(database);

		await expect(database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			payer: 'user-1',
			status: 'pending',
			date_created: '2026-11-02',
			date_updated: '2026-11-02',
			cancel_at_period_end: false,
		})).rejects.toMatchObject({
			message: 'insert into `subscriptions` (`cancel_at_period_end`,'
				+ ' `date_created`, `date_updated`, `payer`, `plan`, `provider`,'
				+ ' `status`) values (false, \'2026-11-02\', \'2026-11-02\','
				+ ' \'user-1\', 1, \'mollie\', \'pending\') - SQLITE_CONSTRAINT:'
				+ ' UNIQUE constraint failed: subscriptions.payer,'
				+ ' subscriptions.plan',
		});
	});

	test('stores an ending row beside a running one of its plan', async () => {
		await addExclusiveGroupTable.config.up(database);

		await database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			payer: 'user-1',
			status: 'active',
			date_created: '2026-11-02',
			date_updated: '2026-11-02',
			cancel_at_period_end: true,
		});

		expect(await database('subscriptions')
			.select('id')
			.where('plan', 1))
			.toEqual([{ id: 1 }, { id: 4 }]);
	});

	test('gives back each plan its group name, or its code', async () => {
		await addExclusiveGroupTable.config.up(database);
		await addExclusiveGroupTable.config.down(database);

		expect(await database('subscription_plans')
			.select('id', 'code', 'exclusive_group'))
			.toEqual([
				{ id: 1, code: 'solo', exclusive_group: 'solo' },
				{ id: 2, code: 'pro', exclusive_group: 'team' },
				{ id: 3, code: 'max', exclusive_group: 'team' },
				{ id: 4, code: 'odd', exclusive_group: 'other' },
			]);

		expect(await database('subscriptions').select('id', 'exclusive_group'))
			.toEqual([
				{ id: 1, exclusive_group: 'solo' },
				{ id: 2, exclusive_group: 'team' },
				{ id: 3, exclusive_group: 'other' },
			]);

		expect(await database('sqlite_master')
			.select('name')
			.whereIn('name', [
				'subscription_exclusive_groups',
				'subscriptions_running_group_unique',
				'subscriptions_running_plan_unique',
			]))
			.toEqual([{ name: 'subscriptions_running_group_unique' }]);
	});
});
