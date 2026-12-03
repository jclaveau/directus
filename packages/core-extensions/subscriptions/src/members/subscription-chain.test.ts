import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { ResumedSubscriptionLockedError } from '../errors.js';
import {
	createSubscriptionTables,
} from '../migrations/create-subscription-tables.js';
import {
	findOngoingContinuation,
	listResumedChainIds,
	refuseResumedSeatDelete,
	refuseResumedSubscriptionWrite,
} from './subscription-chain.js';

let database: Knex;

beforeEach(async () => {
	database = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
		pool: { min: 1, max: 1 },
	});

	await createSubscriptionTables.config.up(database);

	await database('subscription_plans').insert({
		code: 'pro',
		name: 'Pro',
		policy: 'policy-1',
		amount: 10,
		currency: 'EUR',
		interval: '{"months":1}',
	});
});

afterEach(async () => {
	await database.destroy();
});

describe('findOngoingContinuation', () => {
	test('finds the active row a resume created', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				continues: 1,
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
		]);

		expect(await findOngoingContinuation(
			database,
			1,
			new Date('2026-12-03T00:00:00Z'),
		)).toEqual(2);
	});

	test('skips a resume canceled before its first charge', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
			{
				plan: 1,
				provider: 'mollie',
				status: 'canceled',
				continues: 1,
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				continues: 2,
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
		]);

		expect(await findOngoingContinuation(
			database,
			1,
			new Date('2026-12-03T00:00:00Z'),
		)).toEqual(3);
	});

	test('finds none for a row no resume carries on', async () => {
		await database('subscriptions').insert({
			plan: 1,
			provider: 'mollie',
			status: 'active',
			date_created: '2026-11-01T00:00:00.000Z',
			date_updated: '2026-11-01T00:00:00.000Z',
		});

		expect(await findOngoingContinuation(
			database,
			1,
			new Date('2026-12-03T00:00:00Z'),
		)).toEqual(null);
	});
});

describe('refuseResumedSubscriptionWrite', () => {
	test('refuses a manager of a resumed row', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				continues: 1,
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
		]);

		await database('subscription_managers')
			.insert({ subscription: 1, user: 'user-1' });

		await expect(refuseResumedSubscriptionWrite(database, 1, 'user-1'))
			.rejects
			.toThrow(new ResumedSubscriptionLockedError({
				subscriptionId: 1,
				continuationId: 2,
			}));
	});

	test('tells a stranger nothing', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				continues: 1,
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
		]);

		await expect(refuseResumedSubscriptionWrite(database, 1, 'user-2'))
			.resolves
			.toEqual(undefined);
	});
});

describe('refuseResumedSeatDelete', () => {
	test('refuses deleting a seat of a resumed row', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				continues: 1,
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
		]);

		await database('subscription_beneficiaries').insert([
			{ subscription: 1, user: 'user-1' },
			{ subscription: 2, user: 'user-1' },
		]);

		await expect(refuseResumedSeatDelete(database, [2, 1]))
			.rejects
			.toThrow(new ResumedSubscriptionLockedError({
				subscriptionId: 1,
				continuationId: 2,
			}));
	});

	test('lets a seat of the newest row go', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				continues: 1,
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
		]);

		await database('subscription_beneficiaries').insert([
			{ subscription: 1, user: 'user-1' },
			{ subscription: 2, user: 'user-1' },
		]);

		await expect(refuseResumedSeatDelete(database, [2]))
			.resolves
			.toEqual(undefined);
	});
});

describe('listResumedChainIds', () => {
	test('lists the rows a row carries on, newest first', async () => {
		await database('subscriptions').insert([
			{
				plan: 1,
				provider: 'mollie',
				status: 'canceled',
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
			{
				plan: 1,
				provider: 'mollie',
				status: 'canceled',
				continues: 1,
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
			{
				plan: 1,
				provider: 'mollie',
				status: 'active',
				continues: 2,
				date_created: '2026-11-01T00:00:00.000Z',
				date_updated: '2026-11-01T00:00:00.000Z',
			},
		]);

		expect(await listResumedChainIds(database, 3)).toEqual([2, 1]);
	});
});
