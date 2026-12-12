import knex from 'knex';
import { expect, test } from 'vitest';
import { addCheckoutColumns } from './add-checkout-columns.js';
import { addExclusiveGroups } from './add-exclusive-groups.js';
import { createSubscriptionTables } from './create-subscription-tables.js';
import {
	requireSubscriptionExclusiveGroups,
} from './require-subscription-exclusive-groups.js';

test('gives a row without a group its plan\'s, then refuses one', async () => {
	const database = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
		pool: { min: 1, max: 1 },
	});

	await createSubscriptionTables.config.up(database);
	await addCheckoutColumns.config.up(database);
	await addExclusiveGroups.config.up(database);

	await database('subscription_plans').insert({
		code: 'monthly',
		exclusive_group: 'student',
		name: 'Monthly',
		policy: 'policy-1',
		amount: 10,
		currency: 'EUR',
		interval: '{"months":1}',
	});

	await database('subscriptions').insert({
		plan: 1,
		provider: 'stripe',
		payer: 'user-1',
		status: 'active',
		date_created: new Date('2026-11-01T00:00:00Z'),
		date_updated: new Date('2026-11-01T00:00:00Z'),
		cancel_at_period_end: false,
	});

	await requireSubscriptionExclusiveGroups.config.up(database);

	expect(await database('subscriptions').select('id', 'exclusive_group'))
		.toEqual([{ id: 1, exclusive_group: 'student' }]);

	await expect(database('subscriptions').insert({
		plan: 1,
		provider: 'mollie',
		payer: 'user-2',
		status: 'active',
		date_created: '2026-11-01',
		date_updated: '2026-11-01',
		cancel_at_period_end: false,
	})).rejects.toMatchObject({
		message: 'insert into `subscriptions` (`cancel_at_period_end`,'
			+ ' `date_created`, `date_updated`, `payer`, `plan`, `provider`,'
			+ ' `status`) values (false, \'2026-11-01\', \'2026-11-01\','
			+ ' \'user-2\', 1, \'mollie\', \'active\')'
			+ ' - SQLITE_CONSTRAINT: NOT NULL constraint failed:'
			+ ' subscriptions.exclusive_group',
	});

	await database.destroy();
});

test('keeps the running-group index', async () => {
	const database = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
		pool: { min: 1, max: 1 },
	});

	await createSubscriptionTables.config.up(database);
	await addCheckoutColumns.config.up(database);
	await addExclusiveGroups.config.up(database);
	await requireSubscriptionExclusiveGroups.config.up(database);

	await database('subscription_plans').insert({
		code: 'monthly',
		exclusive_group: 'student',
		name: 'Monthly',
		policy: 'policy-1',
		amount: 10,
		currency: 'EUR',
		interval: '{"months":1}',
	});

	await database('subscriptions').insert({
		plan: 1,
		exclusive_group: 'student',
		provider: 'stripe',
		payer: 'user-1',
		status: 'active',
		date_created: '2026-11-01',
		date_updated: '2026-11-01',
		cancel_at_period_end: false,
	});

	await expect(database('subscriptions').insert({
		plan: 1,
		exclusive_group: 'student',
		provider: 'mollie',
		payer: 'user-1',
		status: 'active',
		date_created: '2026-11-01',
		date_updated: '2026-11-01',
		cancel_at_period_end: false,
	})).rejects.toMatchObject({
		message: 'insert into `subscriptions` (`cancel_at_period_end`,'
			+ ' `date_created`, `date_updated`, `exclusive_group`, `payer`,'
			+ ' `plan`, `provider`, `status`) values (false, \'2026-11-01\','
			+ ' \'2026-11-01\', \'student\', \'user-1\', 1, \'mollie\', \'active\')'
			+ ' - SQLITE_CONSTRAINT: UNIQUE constraint failed:'
			+ ' subscriptions.payer, subscriptions.exclusive_group',
	});

	await database.destroy();
});

test('lets a row without a group in again once down', async () => {
	const database = knex({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
		pool: { min: 1, max: 1 },
	});

	await createSubscriptionTables.config.up(database);
	await addCheckoutColumns.config.up(database);
	await addExclusiveGroups.config.up(database);
	await requireSubscriptionExclusiveGroups.config.up(database);
	await requireSubscriptionExclusiveGroups.config.down(database);

	await database('subscription_plans').insert({
		code: 'monthly',
		exclusive_group: 'student',
		name: 'Monthly',
		policy: 'policy-1',
		amount: 10,
		currency: 'EUR',
		interval: '{"months":1}',
	});

	await database('subscriptions').insert({
		plan: 1,
		provider: 'stripe',
		payer: 'user-1',
		status: 'active',
		date_created: '2026-11-01',
		date_updated: '2026-11-01',
		cancel_at_period_end: false,
	});

	expect(await database('subscriptions').select('id', 'exclusive_group'))
		.toEqual([{ id: 1, exclusive_group: null }]);

	await database.destroy();
});
