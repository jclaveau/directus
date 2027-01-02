import {
	ForbiddenError,
	InvalidPayloadError,
	ReauthenticationRequiredError,
	RecordNotUniqueError,
} from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import type { MutationOptions } from '@directus/types';
import { oneLine } from '@directus/utils';
import { FailedValidationError } from '@directus/validation';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	onTestFinished,
	test,
	vi,
} from 'vitest';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import { AuthEventsService } from './auth-events.js';
import { ItemsService } from './items.js';
import {
	AddressVerifiedOnOtherAccountError,
	AddressVerifiedOnThisAccountError,
	UserEmailsService,
} from './user-emails.js';
import { UserIdentitiesService } from './user-identities.js';

vi.mock('../utils/clear-caches-after-commit.js', () => {
	return {
		flushResponseCacheAfterCommit: vi.fn(),
	};
});

vi.mock('../../src/database/index', () => {
	return {
		default: vi.fn(),
		getDatabaseForAccountability: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('postgres'),
	};
});

vi.mock('@directus/env', () => {
	return {
		useEnv: vi.fn().mockReturnValue({
			EMAIL_TEMPLATES_PATH: './templates',
			REAUTHENTICATION_TTL: '5m',
		}),
	};
});

const schema = new SchemaBuilder()
	.collection('directus_user_emails', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('address').string();
		c.field('contact').boolean();
		c.field('date_created').timestamp();
		c.field('identities').o2m('directus_user_identities', 'email');
	})
	.collection('directus_user_identities', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('kind').string();
		c.field('value').string();
		c.field('email').uuid();
	})
	.collection('directus_auth_events', (c) => {
		c.field('id').id();
		c.field('event').string();
	})
	.build();

const db = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(db);

// The transaction a create runs in
const trx = Object.create(db, { isTransaction: { value: true } });

beforeEach(() => {
	vi.spyOn(AuthEventsService.prototype, 'createMany').mockResolvedValue([1]);
});

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
	vi.mocked(flushResponseCacheAfterCommit).mockClear();
});

describe('the address an account is read by', () => {
	test('readContactAddress takes the flagged row, then the oldest', async () => {
		tracker.on.select('directus_user_emails')
			.response({ address: 'ada@example.com' });

		await expect(new UserEmailsService({ knex: db, schema })
			.readContactAddress('user-ada')).resolves.toBe('ada@example.com');

		expect(tracker.history.select).toMatchObject([{
			sql: 'select "address" from "directus_user_emails" where "user" = $1'
				+ ' order by "contact" desc, "date_created" asc, "id" asc limit $2',
			bindings: ['user-ada', 1],
		}]);
	});

	test('readContactAddress is null for an account without one', async () => {
		tracker.on.select('directus_user_emails').response(undefined);

		await expect(new UserEmailsService({ knex: db, schema })
			.readContactAddress('user-ada')).resolves.toBe(null);
	});

	test('readMailAddress reads the proven rows only (171 A)', async () => {
		tracker.on.select('directus_user_emails')
			.response({ address: 'ada@example.com' });

		await expect(new UserEmailsService({ knex: db, schema })
			.readMailAddress('user-ada')).resolves.toBe('ada@example.com');

		expect(tracker.history.select).toMatchObject([{
			sql: 'select "address" from "directus_user_emails"'
				+ ' where "user" = $1 and exists (select 1'
				+ ' from "directus_user_identities"'
				+ ' where "directus_user_identities"."email"'
				+ ' = "directus_user_emails"."id")'
				+ ' order by "contact" desc, "date_created" asc, "id" asc limit $2',
			bindings: ['user-ada', 1],
		}]);
	});

	test('readMailAddress is null for an account verifying none', async () => {
		tracker.on.select('directus_user_emails').response(undefined);

		await expect(new UserEmailsService({ knex: db, schema })
			.readMailAddress('user-ada')).resolves.toBe(null);
	});
});

describe('an address belongs to one account', () => {
	test('an address another account holds, case aside, is refused', async () => {
		tracker.on.select('directus_user_emails').response([
			{ user: 'user-own', address: 'own@example.com' },
		]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-other', address: 'Own@Example.com' },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-other', address: 'Own@Example.com' }],
			{
				preMutationError: new AddressVerifiedOnOtherAccountError({
					collection: 'directus_user_emails',
					field: 'address',
					value: 'own@example.com',
				}),
			},
		]]);

		// 83 A: postgres folds both sides, not JavaScript
		expect(tracker.history.select).toMatchObject([{
			sql: 'select "user", "address" from "directus_user_emails"'
				+ ' where LOWER("address") IN (LOWER($1))',
			bindings: ['Own@Example.com'],
		}]);
	});

	test('an address the same account holds is refused', async () => {
		tracker.on.select('directus_user_emails').response([
			{ user: 'user-own', address: 'own@example.com' },
		]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-own', address: 'other@example.com' },
			{ user: 'user-own', address: 'Own@Example.com' },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-own', address: 'other@example.com' },
				{ user: 'user-own', address: 'Own@Example.com' },
			],
			{
				preMutationError: new AddressVerifiedOnThisAccountError({
					collection: 'directus_user_emails',
					field: 'address',
					value: 'own@example.com',
				}),
			},
		]]);
	});

	test(oneLine`
		an address its own account holds is named as this account's when
		GraphQL nests the account as a null-prototype { id } (153 A)
	`, async () => {
		tracker.on.select('directus_user_emails').response([
			{ user: 'user-own', address: 'own@example.com' },
		]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		const nestedUser = Object.assign(Object.create(null), { id: 'user-own' });
		const opts: MutationOptions = {};

		await new UserEmailsService({ knex: trx, schema }).createMany(
			[{ user: nestedUser, address: 'own@example.com' }],
			opts,
		);

		expect(opts.preMutationError?.message).toBe(
			'"own@example.com" is already an address of this account.',
		);

		expect(opts.preMutationError).toStrictEqual(
			new AddressVerifiedOnThisAccountError({
				collection: 'directus_user_emails',
				field: 'address',
				value: 'own@example.com',
			}),
		);
	});

	test('153 A: a held address is named with whose account holds it', () => {
		expect(new AddressVerifiedOnThisAccountError({
			collection: 'directus_user_emails',
			field: 'address',
			value: 'own@example.com',
		})).toMatchObject({
			message: '"own@example.com" is already an address of this account.',
			code: 'RECORD_NOT_UNIQUE',
			status: 400,
			extensions: {
				collection: 'directus_user_emails',
				field: 'address',
				value: 'own@example.com',
			},
		});

		expect(new AddressVerifiedOnOtherAccountError({
			collection: 'directus_user_emails',
			field: 'address',
			value: 'own@example.com',
		})).toMatchObject({
			message: '"own@example.com" is already linked to another account.',
			code: 'RECORD_NOT_UNIQUE',
			status: 400,
			extensions: {
				collection: 'directus_user_emails',
				field: 'address',
				value: 'own@example.com',
			},
		});
	});

	test('one address sent twice, case aside, is refused unread', async () => {
		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-own', address: 'new@example.com' },
			{ user: 'user-other', address: 'NEW@example.com' },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-own', address: 'new@example.com' },
				{ user: 'user-other', address: 'NEW@example.com' },
			],
			{
				preMutationError: new RecordNotUniqueError({
					collection: 'directus_user_emails',
					field: 'address',
					value: '["new@example.com"]',
				}),
			},
		]]);

		expect(tracker.history.select).toStrictEqual([]);
	});

	test.each([
		{ user: 'user-own', address: 'not-an-address' },
		{ user: 'user-own' },
	])('the row %j holds no valid address: refused unread', async (sentRow) => {
		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: trx, schema }).createMany([sentRow]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[sentRow],
			{
				preMutationError: new FailedValidationError({
					field: 'address',
					type: 'email',
					path: [],
				}),
			},
		]]);

		expect(tracker.history.select).toStrictEqual([]);
	});
});

describe('who creates an address', () => {
	test('a non-admin create is refused (79 B)', async () => {
		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({
			knex: trx,
			schema,
			accountability: { user: 'user-eve', role: 'staff', admin: false } as any,
		}).createMany([{ user: 'user-admin', address: 'eve@example.com' }]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-admin', address: 'eve@example.com' }],
			{
				preMutationError: new InvalidPayloadError({
					reason: 'Only the register, login and invite flows write an address',
				}),
			},
		]]);

		expect(tracker.history.select).toStrictEqual([]);
	});

	test(oneLine`
		an admin's create on its own account from a session that proved nothing
		lately is refused (189 A)
	`, async () => {
		tracker.on.select('directus_sessions').response(undefined);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({
			knex: trx,
			schema,
			accountability: {
				user: 'user-admin',
				admin: true,
				session: 'session-admin',
			} as any,
		}).createMany([{ user: 'user-admin', address: 'new@example.com' }]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-admin', address: 'new@example.com' }],
			{ preMutationError: new ReauthenticationRequiredError() },
		]]);
	});

	test(oneLine`
		an admin's create on its own account from a session that proved nothing
		lately is refused, its user nested as GraphQL sends it (189 A)
	`, async () => {
		tracker.on.select('directus_sessions').response(undefined);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({
			knex: trx,
			schema,
			accountability: {
				user: 'user-admin',
				admin: true,
				session: 'session-admin',
			} as any,
		}).createMany([
			{ user: { id: 'user-admin' }, address: 'new@example.com' } as any,
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: { id: 'user-admin' }, address: 'new@example.com' }],
			{ preMutationError: new ReauthenticationRequiredError() },
		]]);
	});

	test('an error the caller found first is kept', async () => {
		const callerError = new Error('found by the caller');

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({
			knex: trx,
			schema,
			accountability: { user: 'user-eve', role: 'staff', admin: false } as any,
		}).createMany(
			[{ user: 'user-admin', address: 'eve@example.com' }],
			{ preMutationError: callerError as any },
		);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-admin', address: 'eve@example.com' }],
			{ preMutationError: callerError },
		]]);
	});

	test('an admin create goes through (79 B)', async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-ada' }]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await expect(new UserEmailsService({
			knex: trx,
			schema,
			accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
		}).createMany([{ user: 'user-ada', address: 'ada@example.com' }]))
			.resolves.toStrictEqual(['email-new']);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-ada', address: 'ada@example.com' }],
			{},
		]]);
	});

	test('a create of no row reads nothing', async () => {
		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: trx, schema }).createMany([]);

		expect(superCreateMany.mock.calls).toStrictEqual([[[], {}]]);
		expect(tracker.history.select).toStrictEqual([]);
	});

	test('a "contact" other than a boolean is refused (point 18 A)', async () => {
		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-own', address: 'own@x.test', contact: 'false' as any },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-own', address: 'own@x.test', contact: 'false' }],
			{
				preMutationError: new InvalidPayloadError({
					reason: '"contact" must be a boolean',
				}),
			},
		]]);
	});
});

test.each([
	{ verified: true },
	{ verified: false },
	{ date_verified: '2026-11-02T09:00:00.000Z' },
	{ user_verified: 'user-admin' },
])('a create sending %j is refused (246 A)', async (verificationKeys) => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserEmailsService({ knex: trx, schema }).createMany([
		{ user: 'user-own', address: 'own@x.test', ...verificationKeys },
	]);

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[{ user: 'user-own', address: 'own@x.test', ...verificationKeys }],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'An identity verifies an address: send its "mail-link"'
					+ ' identity instead',
			}),
		},
	]]);

	expect(tracker.history.select).toStrictEqual([]);
});

describe('the events of the added addresses (302 B)', () => {
	test('an address an admin adds names the admin and its ip', async () => {
		vi.useFakeTimers({
			now: new Date('2026-12-03T10:00:00.000Z'),
			toFake: ['Date'],
		});

		onTestFinished(() => {
			vi.useRealTimers();
		});

		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-own' }]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: {
				user: 'user-admin',
				admin: true,
				ip: '203.0.113.7',
			} as any,
		}).createMany([{ user: 'user-own', address: 'new@example.com' }]);

		expect(vi.mocked(AuthEventsService.prototype.createMany).mock.calls)
			.toStrictEqual([[[{
				event: 'address_add',
				address: 'new@example.com',
				from_user: null,
				to_user: 'user-own',
				user_created: 'user-admin',
				ip: '203.0.113.7',
				date_created: new Date('2026-12-03T10:00:00.000Z'),
			}], { bypassEmitAction: expect.any(Function) }]]);

		// The address and its event are committed together
		expect(vi.mocked(AuthEventsService.prototype.createMany).mock.contexts[0])
			.toHaveProperty('knex.isTransaction', true);
	});

	test('an address its account adds names the account', async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-own' }]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({
			knex: trx,
			schema,
			accountability: null,
			requester: { user: 'user-own', ip: '203.0.113.7' },
		}).createMany([{ user: 'user-own', address: 'new@example.com' }]);

		expect(vi.mocked(AuthEventsService.prototype.createMany).mock.calls)
			.toMatchObject([[
				[{ user_created: 'user-own', ip: '203.0.113.7' }],
				{ bypassEmitAction: undefined },
			]]);
	});

	test('an address of an account the create inserted logs none', async () => {
		tracker.on.select('LOWER').response([]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: trx, schema }).createMany(
			[{ user: 'user-new', address: 'new@example.com', contact: true }],
			{ createdParentKeys: ['user-new'] },
		);

		expect(AuthEventsService.prototype.createMany).not.toHaveBeenCalled();
	});

	test('an address a filter cancelled logs none', async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-own' }]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([null as any]);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-own', address: 'new@example.com' },
		]);

		expect(AuthEventsService.prototype.createMany).not.toHaveBeenCalled();
	});
});

describe('the contact address of a create (102 B)', () => {
	test('an account\'s first address is flagged contact', async () => {
		tracker.on.select('LOWER').response([]);
		tracker.on.select('directus_user_emails').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-new', address: 'new@example.com', contact: false },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-new', address: 'new@example.com', contact: true }],
			{},
		]]);

		expect(tracker.history.select).toMatchObject([
			{
				sql: 'select "user", "address" from "directus_user_emails"'
					+ ' where LOWER("address") IN (LOWER($1))',
				bindings: ['new@example.com'],
			},
			{
				sql: 'select distinct "user" from "directus_user_emails"'
					+ ' where "user" in ($1)',
				bindings: ['user-new'],
			},
		]);
	});

	test(oneLine`
		an account GraphQL nests as a null-prototype { id }
		has its first address flagged contact (189 A)
	`, async () => {
		tracker.on.select('LOWER').response([]);
		tracker.on.select('directus_user_emails').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		const nestedUser = Object.assign(Object.create(null), { id: 'user-new' });

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: nestedUser, address: 'new@example.com', contact: false },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: nestedUser, address: 'new@example.com', contact: true }],
			{},
		]]);

		expect(tracker.history.select[1]).toMatchObject({
			sql: 'select distinct "user" from "directus_user_emails"'
				+ ' where "user" in ($1)',
			bindings: ['user-new'],
		});
	});

	test('a further address keeps what it says, uuid case aside', async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-own' }]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'USER-OWN', address: 'new@example.com' },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'USER-OWN', address: 'new@example.com' }],
			{},
		]]);
	});

	test('an address of no account is created as sent', async () => {
		tracker.on.select('LOWER').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ address: 'one@example.com' },
			{ user: null as any, address: 'two@example.com' },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ address: 'one@example.com' },
				{ user: null, address: 'two@example.com' },
			],
			{},
		]]);

		expect(tracker.history.select).toHaveLength(1);
	});

	test('an empty account given two unflagged addresses is refused', async () => {
		tracker.on.select('LOWER').response([]);
		tracker.on.select('directus_user_emails').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-new', address: 'one@example.com' },
			{ user: 'user-new', address: 'two@example.com' },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-new', address: 'one@example.com' },
				{ user: 'user-new', address: 'two@example.com' },
			],
			{
				preMutationError: new InvalidPayloadError({
					reason: 'An account with several addresses flags one of them'
						+ ' "contact"',
				}),
			},
		]]);
	});

	test('two addresses of one account flagged contact are refused', async () => {
		tracker.on.select('LOWER').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-own', address: 'one@example.com', contact: true },
			{ user: 'user-own', address: 'two@example.com', contact: true },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-own', address: 'one@example.com', contact: true },
				{ user: 'user-own', address: 'two@example.com', contact: true },
			],
			{
				preMutationError: new InvalidPayloadError({
					reason: 'An account flags only one of its addresses "contact"',
				}),
			},
		]]);

		expect(tracker.history.select).toHaveLength(1);
	});

	test(oneLine`
		a new address flagged contact on an account holding a contact one
		is refused (114 B)
	`, async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-own' }]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-own', address: 'new@example.com', contact: true },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-own', address: 'new@example.com', contact: true }],
			{
				preMutationError: new InvalidPayloadError({
					reason: 'An account flags only one of its addresses "contact"',
				}),
			},
		]]);

		expect(tracker.history.select[1]).toMatchObject({
			sql: 'select distinct "user" from "directus_user_emails"'
				+ ' where "user" in ($1) and "contact" = $2',
			bindings: ['user-own', true],
		});
	});

	test(oneLine`
		a new address flagged contact on an account holding no contact one
		goes through (114 B)
	`, async () => {
		tracker.on.select('LOWER').response([]);
		tracker.on.select('directus_user_emails').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: trx, schema }).createMany([
			{ user: 'user-new', address: 'one@example.com', contact: true },
			{ user: 'user-new', address: 'two@example.com' },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-new', address: 'one@example.com', contact: true },
				{ user: 'user-new', address: 'two@example.com' },
			],
			{},
		]]);

		expect(tracker.history.select).toHaveLength(2);
	});

	test(oneLine`
		an address flagged contact of an account the same create inserted
		reads no account (121 A)
	`, async () => {
		tracker.on.select('LOWER').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: trx, schema }).createMany(
			[{ user: 'USER-NEW', address: 'new@example.com', contact: true }],
			{ createdParentKeys: ['user-new'] },
		);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'USER-NEW', address: 'new@example.com', contact: true }],
			{ createdParentKeys: ['user-new'] },
		]]);

		expect(tracker.history.select).toHaveLength(1);
	});

	test(oneLine`
		the one unflagged address of an account the same create inserted
		is flagged contact unread (121 A)
	`, async () => {
		tracker.on.select('LOWER').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: trx, schema }).createMany(
			[{ user: 'user-new', address: 'new@example.com' }],
			{ createdParentKeys: ['user-new'] },
		);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-new', address: 'new@example.com', contact: true }],
			{ createdParentKeys: ['user-new'] },
		]]);

		expect(tracker.history.select).toHaveLength(1);
	});

	test(oneLine`
		an address flagged contact on a stored account holding a contact one
		is still refused next to a created account (121 A)
	`, async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-own' }]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: trx, schema }).createMany(
			[
				{ user: 'user-new', address: 'new@example.com', contact: true },
				{ user: 'user-own', address: 'own@example.com', contact: true },
			],
			{ createdParentKeys: ['user-new'] },
		);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-new', address: 'new@example.com', contact: true },
				{ user: 'user-own', address: 'own@example.com', contact: true },
			],
			{
				createdParentKeys: ['user-new'],
				preMutationError: new InvalidPayloadError({
					reason: 'An account flags only one of its addresses "contact"',
				}),
			},
		]]);

		expect(tracker.history.select[1]).toMatchObject({
			sql: 'select distinct "user" from "directus_user_emails"'
				+ ' where "user" in ($1) and "contact" = $2',
			bindings: ['user-own', true],
		});
	});
});

describe('an update writes no verification', () => {
	test.each([
		{ verified: true },
		{ verified: false, date_verified: '2026-11-02T09:00:00.000Z' as any },
	])('the system writing %j is refused too (90 A)', async (sentData) => {
		const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: db, schema, accountability: null })
			.updateGroups([{ keys: ['email-ann'], data: sentData as any }]);

		expect(superUpdateGroups.mock.calls).toStrictEqual([[
			[{ keys: ['email-ann'], data: sentData }],
			{
				preMutationErrorsByKey: new Map([[
					'email-ann',
					new InvalidPayloadError({
						reason: 'You can\'t change the "verified" value manually',
					}),
				]]),
			},
		]]);
	});
});

describe('a user\'s update writes "contact" only (point 6 C)', () => {
	test('a write of the address is refused', async () => {
		const callerError = new Error('found by the caller');

		const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue([]);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', role: null } as any,
		}).updateGroups(
			[{
				keys: ['email-own', 'email-refused'],
				data: { address: 'new@example.com' },
			}],
			{
				preMutationErrorsByKey: new Map([
					['email-refused', callerError as any],
				]),
			},
		);

		expect(superUpdateGroups.mock.calls).toStrictEqual([[
			[{
				keys: ['email-own', 'email-refused'],
				data: { address: 'new@example.com' },
			}],
			{
				preMutationErrorsByKey: new Map<string, any>([
					['email-refused', callerError],
					[
						'email-own',
						new InvalidPayloadError({
							reason: 'You can\'t change the "address" value manually',
						}),
					],
				]),
			},
		]]);
	});

	test('a "contact" sent as a string is refused (point 18 A)', async () => {
		const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue([]);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', role: null } as any,
		}).updateGroups([
			{ keys: ['email-own'], data: { contact: 'false' as any } },
		]);

		expect(superUpdateGroups.mock.calls).toStrictEqual([[
			[{ keys: ['email-own'], data: { contact: 'false' } }],
			{
				preMutationErrorsByKey: new Map([[
					'email-own',
					new InvalidPayloadError({ reason: '"contact" must be a boolean' }),
				]]),
			},
		]]);
	});

	test('a write of "contact" goes through', async () => {
		const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue(['email-own']);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', role: null } as any,
		}).updateGroups([
			{ keys: ['email-own'], data: { id: 'email-own', contact: true } },
		]);

		expect(superUpdateGroups.mock.calls).toStrictEqual([[
			[{ keys: ['email-own'], data: { id: 'email-own', contact: true } }],
			{},
		]]);
	});
});

describe('the flushes of the response cache (point 3 A)', () => {
	test('a created address flushes it', async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-own' }]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		const service = new UserEmailsService({ knex: trx, schema });

		await service.createMany([
			{ user: 'user-own', address: 'new@example.com' },
		]);

		expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls)
			.toStrictEqual([[trx, service.cache, {}]]);
	});

	test.each([
		{ address: 'new@example.com' },
		{ contact: true },
		{ user: 'user-other' },
	])('a write of %j flushes it (rule 15 B)', async (writtenData) => {
		vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue(['email-own']);

		const service = new UserEmailsService({ knex: db, schema });

		await service.updateGroups([{ keys: ['email-own'], data: writtenData }]);

		expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls)
			.toStrictEqual([[db, service.cache, {}]]);
	});

	test('a write of another key flushes nothing', async () => {
		vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue(['email-own']);

		await new UserEmailsService({ knex: db, schema }).updateGroups([
			{ keys: ['email-own'], data: { date_created: '2026-01-01' } },
		]);

		expect(flushResponseCacheAfterCommit).not.toHaveBeenCalled();
	});

	test('a delete flushes it, reading nothing before its transaction', async () => {
		const superDeleteMany = vi.spyOn(ItemsService.prototype, 'deleteMany')
			.mockResolvedValue(['email-own']);

		const service = new UserEmailsService({ knex: db, schema });

		await expect(service.deleteMany(['email-own']))
			.resolves.toStrictEqual(['email-own']);

		expect(superDeleteMany.mock.calls).toStrictEqual([[['email-own'], {}]]);
		expect(tracker.history.select).toStrictEqual([]);

		expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls)
			.toStrictEqual([[db, service.cache, {}]]);
	});
});

describe('the contact flag an update moves (rule 17 A)', () => {
	test('an update flagging nothing reads nothing', async () => {
		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[
				{ keys: ['email-one'], data: { address: 'one@example.com' } },
				// 101 A: the api's own unflag replaces a row, never checked
				{ keys: ['email-two'], data: { contact: false } },
			],
			db,
			{},
		);

		expect(tracker.history.select).toStrictEqual([]);
	});

	test('an address flagged contact unflags the account\'s others', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true, proven: true },
			{ id: 'email-two', user: 'user-own', contact: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue(['email-one']);

		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[{ keys: ['email-two'], data: { contact: true } }],
			db,
			{},
		);

		expect(updateMany.mock.calls).toStrictEqual([
			[['email-one'], { contact: false }, { bypassEmitAction: undefined }],
		]);

		expect(updateMany.mock.contexts[0]).toMatchObject({ accountability: null });

		expect(tracker.history.select).toMatchObject([{
			sql: 'select "id", "user", "contact", EXISTS (select 1'
				+ ' from "directus_user_identities"'
				+ ' where "directus_user_identities"."email"'
				+ ' = "directus_user_emails"."id") AS "proven"'
				+ ' from "directus_user_emails" where "user" in'
				+ ' (select "user" from "directus_user_emails" where "id" in ($1))'
				+ ' order by "date_created" asc, "id" asc',
			bindings: ['email-two'],
		}]);
	});

	test('the contact address flagged again unflags none', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true, proven: true },
			{ id: 'email-two', user: 'user-own', contact: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[{ keys: ['email-one'], data: { contact: true } }],
			db,
			{},
		);

		expect(updateMany).not.toHaveBeenCalled();
	});

	test('two addresses of one account flagged at once are refused', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true, proven: true },
			{ id: 'email-two', user: 'user-own', contact: false, proven: true },
			{ id: 'email-three', user: 'user-own', contact: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue([]);

		await expect(new UserEmailsService({ knex: db, schema })[
			'validateGroupsToUpdate'
		](
			[{ keys: ['email-two', 'email-three'], data: { contact: true } }],
			db,
			{},
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'An account flags only one of its addresses "contact"',
		}));

		expect(updateMany).not.toHaveBeenCalled();
	});

	test('an admin unflagging the contact address is refused (102 B)', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true, proven: true },
			{ id: 'email-two', user: 'user-own', contact: false, proven: true },
		]);

		await expect(new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
		})['validateGroupsToUpdate'](
			[{ keys: ['email-one'], data: { contact: false } }],
			db,
			{},
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The address "email-one" is the account\'s contact address:'
				+ ' flag another one contact instead',
		}));
	});

	test('an address named upper-cased is flagged (82 A\')', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true, proven: true },
			{ id: 'email-two', user: 'user-own', contact: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue(['email-one']);

		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[{ keys: ['EMAIL-TWO'], data: { contact: true } }],
			db,
			{},
		);

		expect(updateMany.mock.calls).toStrictEqual([
			[['email-one'], { contact: false }, { bypassEmitAction: undefined }],
		]);
	});

	test('an unverified contact address is flagged contact again', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true, proven: false },
			{ id: 'email-two', user: 'user-own', contact: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[{ keys: ['email-one'], data: { contact: true } }],
			db,
			{},
		);

		expect(updateMany.mock.calls).toStrictEqual([]);
	});

	test('an unverified address named upper-cased is refused (82 A\')', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true, proven: true },
			{ id: 'email-two', user: 'user-own', contact: false, proven: false },
		]);

		await expect(new UserEmailsService({ knex: db, schema })[
			'validateGroupsToUpdate'
		](
			[{ keys: ['EMAIL-TWO'], data: { contact: true } }],
			db,
			{},
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The address "email-two" is not verified',
		}));
	});

	test('an admin hands the flag over in one write', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true, proven: true },
			{ id: 'email-two', user: 'user-own', contact: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue(['email-one']);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
		})['validateGroupsToUpdate'](
			[
				{ keys: ['email-one'], data: { contact: false } },
				{ keys: ['email-two'], data: { contact: true } },
			],
			db,
			{},
		);

		expect(updateMany.mock.calls).toStrictEqual([
			[['email-one'], { contact: false }, { bypassEmitAction: undefined }],
		]);

		expect(tracker.history.select[0]!.bindings)
			.toStrictEqual(['email-two', 'email-one']);
	});

	test.each([
		{
			accountRows: [
				{ id: 'email-old', user: 'user-own', contact: true, proven: false },
				{ id: 'email-own', user: 'user-own', contact: false, proven: false },
			],
			situation: 'a later address of an account verifying none',
		},
		{
			accountRows: [
				{ id: 'email-own', user: 'user-own', contact: false, proven: false },
				{ id: 'email-new', user: 'user-own', contact: true, proven: true },
			],
			situation: 'the oldest address of an account verifying another',
		},
	])('$situation is refused contact while unverified (82 A\')', async ({
		accountRows,
	}) => {
		tracker.on.select('directus_user_emails').response(accountRows);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue([]);

		await expect(new UserEmailsService({ knex: db, schema })[
			'validateGroupsToUpdate'
		](
			[{ keys: ['email-own'], data: { contact: true } }],
			db,
			{},
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The address "email-own" is not verified',
		}));

		expect(updateMany).not.toHaveBeenCalled();
	});

	test('the oldest address of an account verifying none is taken', async () => {
		tracker.on.select('directus_users').response({ tfa_secret: null });

		tracker.on.select('directus_user_emails').response([
			{ id: 'email-own', user: 'user-own', contact: false, proven: false },
			{ id: 'email-new', user: 'user-own', contact: true, proven: false },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[{ keys: ['email-own'], data: { contact: true } }],
			db,
			{},
		);

		expect(updateMany.mock.calls).toStrictEqual([
			[['email-new'], { contact: false }, { bypassEmitAction: undefined }],
		]);
	});

	test('an account with a second factor flags none unverified (332 A)', async () => {
		tracker.on.select('directus_users').response({ tfa_secret: 'secret' });

		tracker.on.select('directus_user_emails').response([
			{ id: 'email-own', user: 'user-own', contact: false, proven: false },
			{ id: 'email-new', user: 'user-own', contact: true, proven: false },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue([]);

		await expect(
			new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
				[{ keys: ['email-own'], data: { contact: true } }],
				db,
				{},
			),
		).rejects.toThrow(new InvalidPayloadError({
			reason: 'The address "email-own" is not verified',
		}));

		expect(tracker.history.select[1]).toMatchObject({
			sql: 'select "tfa_secret" from "directus_users" where "id" = $1 limit $2',
			bindings: ['user-own', 1],
		});

		expect(updateMany).not.toHaveBeenCalled();
	});

	test('a session proving nothing lately flags no contact (460 A)', async () => {
		tracker.on.select('directus_sessions').response(undefined);

		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true, proven: true },
			{ id: 'email-two', user: 'user-own', contact: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue([]);

		await expect(new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', session: 'session-own' } as any,
		})['validateGroupsToUpdate'](
			[{ keys: ['email-two'], data: { contact: true } }],
			db,
			{},
		)).rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(updateMany).not.toHaveBeenCalled();
	});

	test('another account\'s contact moves with no recent proof (460 A)', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-other', contact: true, proven: true },
			{ id: 'email-two', user: 'user-other', contact: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue(['email-one']);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', session: 'session-own' } as any,
		})['validateGroupsToUpdate'](
			[{ keys: ['email-two'], data: { contact: true } }],
			db,
			{},
		);

		expect(tracker.history.select).toHaveLength(1);
		expect(updateMany).toHaveBeenCalledOnce();
	});
});

describe('updateAccountEmail (point 6 C)', () => {
	test('a session that proved nothing lately moves no contact (455 A)', async () => {
		tracker.on.select('directus_sessions').response(undefined);

		const updateOne = vi.spyOn(UserEmailsService.prototype, 'updateOne')
			.mockResolvedValue('email-two');

		await expect(new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', session: 'session-own' } as any,
		}).updateAccountEmail('user-own', 'email-two', { contact: true }))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(updateOne).not.toHaveBeenCalled();
	});

	test('an empty payload asks no recent proof (455 A)', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true },
		]);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', session: 'session-own' } as any,
		}).updateAccountEmail('user-own', 'email-one', {});

		expect(tracker.history.select).toMatchObject([{
			sql: 'select "id", "user", "contact" from "directus_user_emails"'
				+ ' where "user" = $1 for update',
		}]);
	});

	test.each([
		[
			{ address: 'new@example.com' },
			'You can\'t change the "address" value manually',
		],
		[
			{ verified: true },
			'You can\'t change the "verified" value manually',
		],
		[
			{ contact: 'false' as any },
			'"contact" must be a boolean',
		],
	])('refuses %j unread: %s', async (sentData, reason) => {
		await expect(new UserEmailsService({ knex: db, schema })
			.updateAccountEmail('user-own', 'email-one', sentData as any))
			.rejects.toStrictEqual(new InvalidPayloadError({ reason }));

		expect(tracker.history.select).toStrictEqual([]);
	});

	test('refuses an address of another account', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true },
		]);

		await expect(new UserEmailsService({ knex: db, schema })
			.updateAccountEmail('user-own', 'email-nine', { contact: true }))
			.rejects.toStrictEqual(new ForbiddenError({
				reason: 'The address "email-nine" isn\'t one of the account\'s',
			}));

		expect(tracker.history.select).toMatchObject([{
			sql: 'select "id", "user", "contact" from "directus_user_emails"'
				+ ' where "user" = $1 for update',
			bindings: ['user-own'],
		}]);
	});

	test('flags an own address, its uuid in any case', async () => {
		tracker.on.select('directus_sessions')
			.response({ last_reauthentication: new Date() });

		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true },
			{ id: 'email-two', user: 'user-own', contact: false },
		]);

		const updateOne = vi.spyOn(UserEmailsService.prototype, 'updateOne')
			.mockResolvedValue('email-two');

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: {
				user: 'user-own',
				role: null,
				session: 'session-own',
			} as any,
		}).updateAccountEmail('user-own', 'EMAIL-TWO', { contact: true });

		expect(updateOne.mock.calls).toStrictEqual([
			[
				'EMAIL-TWO',
				{ contact: true },
				{ bypassEmitAction: expect.any(Function) },
			],
		]);

		expect(updateOne.mock.contexts[0]).toMatchObject({ accountability: null });
	});

	test('refuses unflagging the contact address (101 A)', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: false },
			{ id: 'email-two', user: 'user-own', contact: true },
		]);

		const updateOne = vi.spyOn(UserEmailsService.prototype, 'updateOne')
			.mockResolvedValue('email-two');

		await expect(new UserEmailsService({ knex: db, schema })
			.updateAccountEmail('user-own', 'email-two', { contact: false }))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'The address "email-two" is the account\'s contact address:'
					+ ' flag another one contact instead',
			}));

		expect(updateOne).not.toHaveBeenCalled();
	});

	test('writes nothing for an empty payload on an own address', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true },
		]);

		const updateOne = vi.spyOn(UserEmailsService.prototype, 'updateOne')
			.mockResolvedValue('email-one');

		await new UserEmailsService({ knex: db, schema })
			.updateAccountEmail('user-own', 'email-one', {});

		expect(updateOne).not.toHaveBeenCalled();
	});
});

describe('removeAccountEmail', () => {
	test('a session that proved nothing lately is refused (157 A)', async () => {
		tracker.on.select('directus_sessions').response(undefined);

		await expect(new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada', session: 'session-ada' } as any,
		}).removeAccountEmail('user-ada', 'email-one'))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(tracker.history.select).toMatchObject([{
			sql: 'select "proof"."last_reauthentication"'
				+ ' from "directus_sessions" as "session"'
				+ ' inner join "directus_sessions" as "proof"'
				+ ' on "proof"."login_id" = "session"."login_id"'
				+ ' where "session"."token" = $1 and "session"."user" = $2'
				+ ' and "session"."expires" >= $3'
				+ ' and "proof"."last_reauthentication" >= $4'
				+ ' order by "proof"."last_reauthentication" desc limit $5',
		}]);
	});

	test('refuses an address of another account', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true },
		]);

		const deleteOne = vi.spyOn(UserEmailsService.prototype, 'deleteOne')
			.mockResolvedValue('email-nine');

		await expect(new UserEmailsService({ knex: db, schema })
			.removeAccountEmail('user-own', 'email-nine'))
			.rejects.toStrictEqual(new ForbiddenError({
				reason: 'The address "email-nine" isn\'t one of the account\'s',
			}));

		expect(deleteOne).not.toHaveBeenCalled();
	});

	test('deletes an own address, writing no revision', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', contact: true },
			{ id: 'email-two', user: 'user-own', contact: false },
		]);

		const deleteOne = vi.spyOn(UserEmailsService.prototype, 'deleteOne')
			.mockResolvedValue('email-two');

		await new UserEmailsService({ knex: db, schema })
			.removeAccountEmail('user-own', 'email-two');

		expect(deleteOne.mock.calls).toStrictEqual([[
			'email-two',
			{ bypassEmitAction: expect.any(Function) },
		]]);

		expect(deleteOne.mock.contexts[0]).toMatchObject({ accountability: null });
	});
});

describe('the addresses a delete keeps', () => {
	test(oneLine`
		a delete of an own address from a session that proved nothing lately is
		refused (189 A)
	`, async () => {
		tracker.on.select('directus_user_emails').response([
			{
				id: 'email-one',
				user: 'user-own',
				contact: true,
				address: 'own@example.com',
			},
			{
				id: 'email-two',
				user: 'user-own',
				contact: false,
				address: 'two@example.com',
			},
		]);

		tracker.on.select('directus_sessions').response(undefined);

		await expect(new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', session: 'session-own' } as any,
		})['validateKeysToDelete'](['email-two'], {}, db))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(tracker.history.insert).toStrictEqual([]);
	});

	test.each(['email-one', 'EMAIL-ONE'])(
		'the account\'s last address is refused (point 6 A): %s',
		async (deletedKey) => {
			tracker.on.select('directus_user_emails').response([
				{
					id: 'email-one',
					user: 'user-own',
					contact: true,
					address: 'own@example.com',
				},
				{
					id: 'email-other',
					user: 'user-other',
					contact: true,
					address: 'other@example.com',
				},
			]);

			await expect(new UserEmailsService({ knex: db, schema })[
				'validateKeysToDelete'
			]([deletedKey], {}, db)).rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'The address "email-one" is the account\'s last address',
			}));

			// Rule 14 A: the delete committing second reads the first one's commit
			expect(tracker.history.select).toMatchObject([{
				sql: 'select "id", "user", "contact", "address"'
					+ ' from "directus_user_emails" where "user" in'
					+ ' (select "user" from "directus_user_emails"'
					+ ' where "id" in ($1)) for update',
				bindings: [deletedKey],
			}]);
		},
	);

	test.each(['email-one', 'EMAIL-ONE'])(
		'the account\'s contact address is refused (101 A): %s',
		async (deletedKey) => {
			tracker.on.select('directus_user_emails').response([
				{
					id: 'email-one',
					user: 'user-own',
					contact: true,
					address: 'own@example.com',
				},
				{
					id: 'email-two',
					user: 'user-own',
					contact: false,
					address: 'two@example.com',
				},
			]);

			await expect(new UserEmailsService({ knex: db, schema })[
				'validateKeysToDelete'
			]([deletedKey], {}, db)).rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'The address "email-one" is the account\'s contact address:'
					+ ' flag another one contact first',
			}));
		},
	);

	test('another address goes, recorded as removed (180.2 A)', async () => {
		vi.useFakeTimers({
			now: new Date('2026-12-03T10:00:00.000Z'),
			toFake: ['Date'],
		});

		onTestFinished(() => {
			vi.useRealTimers();
		});

		tracker.on.select('directus_user_emails').response([
			{
				id: 'email-one',
				user: 'user-own',
				contact: true,
				address: 'own@example.com',
			},
			{
				id: 'email-two',
				user: 'user-own',
				contact: false,
				address: 'two@example.com',
			},
		]);

		const createEvents = vi.spyOn(AuthEventsService.prototype, 'createMany')
			.mockResolvedValue([1]);

		vi.spyOn(UserIdentitiesService.prototype, 'deleteByQuery')
			.mockResolvedValue(['proof-two']);

		await new UserEmailsService({
			knex: db,
			schema,
			requester: { user: 'user-own', ip: '203.0.113.7' },
		})['validateKeysToDelete'](
			['email-two'],
			{},
			db,
		);

		// 301 A: the identities it proves go with it, an SSO one too
		expect(vi.mocked(UserIdentitiesService.prototype.deleteByQuery).mock.calls)
			.toStrictEqual([[
				{
					filter: { email: { _in: ['email-two'] } },
					limit: -1,
				},
				{ bypassLimits: true, bypassEmitAction: undefined },
			]]);

		expect(createEvents.mock.calls).toStrictEqual([[[{
			event: 'address_remove',
			address: 'two@example.com',
			from_user: 'user-own',
			to_user: null,
			user_created: 'user-own',
			ip: '203.0.113.7',
			date_created: new Date('2026-12-03T10:00:00.000Z'),
		}], { bypassEmitAction: undefined }]]);
	});
});

describe('an admin imports the addresses it exported (247 C)', () => {
	test.each([
		[['1d000000-0000-4000-8000-000000000001'], {}],
		[
			[
				'1d000000-0000-4000-8000-000000000001',
				'1d000000-0000-4000-8000-000000000002',
			],
			{ identities: ['1d000000-0000-4000-8000-000000000001'] },
		],
	])('proved by %j, the update writes %j', async (provingIds, writtenData) => {
		tracker.on.select('"directus_user_emails"').response([{
			id: 'e0000000-0000-4000-8000-000000000001',
			user: 'ada00000-0000-4000-8000-000000000000',
			address: 'ada@x.io',
			contact: true,
			date_created: new Date('2026-01-01T00:00:00.000Z'),
		}]);

		tracker.on.select('"directus_user_identities"').response(
			provingIds.map((id) => {
				return { id, email: 'e0000000-0000-4000-8000-000000000001' };
			}),
		);

		const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue([]);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-admin', admin: true } as any,
		}).updateGroups([{
			keys: ['e0000000-0000-4000-8000-000000000001'],
			data: {
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada@x.io',
				contact: true,
				date_created: '2026-01-01T00:00:00.000Z',
				identities: ['1d000000-0000-4000-8000-000000000001'],
			} as any,
		}]);

		expect(superUpdateGroups.mock.calls[0]![0]).toStrictEqual([{
			keys: ['e0000000-0000-4000-8000-000000000001'],
			data: writtenData,
		}]);
	});

	test('a created address keeps its date', async () => {
		tracker.on.select('"directus_user_emails"').response([]);
		tracker.on.update('directus_user_emails').response(1);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['e0000000-0000-4000-8000-000000000001']);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-admin', admin: true } as any,
		}).createMany([{
			user: 'ada00000-0000-4000-8000-000000000000',
			address: 'ada@x.io',
			contact: true,
			date_created: '2026-01-01T00:00:00.000Z',
		}]);

		expect(tracker.history.update).toMatchObject([{
			sql: 'update "directus_user_emails" set "date_created" = $1'
				+ ' where "id" = $2',
			bindings: [
				'2026-01-01T00:00:00.000Z',
				'e0000000-0000-4000-8000-000000000001',
			],
		}]);

		expect(tracker.history.transactions.map(({ state }) => state))
			.toStrictEqual(['committed']);
	});
});
