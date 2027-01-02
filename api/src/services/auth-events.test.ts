import { SchemaBuilder } from '@directus/schema-builder';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { AuthEventsService, recordAuthEvents } from './auth-events.js';
import { ItemsService } from './items.js';

vi.mock('../../src/database/index', () => {
	return {
		default: vi.fn(),
		getDatabaseForAccountability: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('postgres'),
	};
});

const schema = new SchemaBuilder()
	.collection('directus_auth_events', (c) => {
		c.field('id').id();
		c.field('event').string();
		c.field('address').string();
		c.field('from_user').uuid();
		c.field('to_user').uuid();
		c.field('date_created').timestamp();
	})
	.build();

const db = knex.default({ client: MockClient });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
});

test('the service reads directus_auth_events', () => {
	expect(new AuthEventsService({ knex: db, schema }).collection)
		.toBe('directus_auth_events');
});

test('the events of one write share date and requester (174 B, 302 B)', async () => {
	vi.useFakeTimers({
		now: new Date('2026-12-03T10:00:00.000Z'),
		toFake: ['Date'],
	});

	onTestFinished(() => {
		vi.useRealTimers();
	});

	const createMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([1, 2]);

	await recordAuthEvents({
		knex: db,
		schema,
		requester: { user: 'user-admin', ip: '203.0.113.7' },
	}, [
		{
			event: 'address_register',
			address: 'ada@example.com',
			to_user: 'user-ada',
		},
		{
			event: 'address_take_back',
			address: 'ada@example.com',
			from_user: 'user-bob',
			to_user: 'user-ada',
		},
	]);

	expect(createMany.mock.calls).toStrictEqual([[[
		{
			event: 'address_register',
			address: 'ada@example.com',
			from_user: null,
			to_user: 'user-ada',
			user_created: 'user-admin',
			ip: '203.0.113.7',
			date_created: new Date('2026-12-03T10:00:00.000Z'),
		},
		{
			event: 'address_take_back',
			address: 'ada@example.com',
			from_user: 'user-bob',
			to_user: 'user-ada',
			user_created: 'user-admin',
			ip: '203.0.113.7',
			date_created: new Date('2026-12-03T10:00:00.000Z'),
		},
	], { bypassEmitAction: undefined }]]);

	expect(createMany.mock.contexts[0]).toMatchObject({
		collection: 'directus_auth_events',
		accountability: null,
	});
});

test.each([
	['203.0.113.7', '203.0.113.7'],
	['2001:db8::1', '2001:db8::1'],
	['foo', null],
	['203.0.113.7:5678', null],
	['a'.repeat(60), null],
	// A zone id is up to the sender: it would overflow the column
	[`fe80::1%${'a'.repeat(60)}`, null],
	[null, null],
])('an event sent from the ip %j keeps %j (303 A)', async (sentIp, keptIp) => {
	const createMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([1]);

	await recordAuthEvents({
		knex: db,
		schema,
		requester: { user: null, ip: sentIp },
	}, [{
		event: 'address_claim',
		address: 'ada@example.com',
		from_user: 'user-bob',
	}]);

	expect(createMany.mock.calls[0]![0]).toStrictEqual([{
		event: 'address_claim',
		address: 'ada@example.com',
		from_user: 'user-bob',
		to_user: null,
		user_created: null,
		ip: keptIp,
		date_created: expect.any(Date),
	}]);
});

test('no event writes nothing', async () => {
	const createMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await recordAuthEvents(
		{ knex: db, schema, requester: { user: null, ip: null } },
		[],
	);

	expect(createMany).not.toHaveBeenCalled();
});
