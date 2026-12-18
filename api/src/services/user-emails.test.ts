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
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import {
	fireNestedActionEvents,
} from '../utils/clear-caches-then-fire-actions.js';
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

vi.mock('../utils/clear-caches-then-fire-actions.js', () => {
	return {
		fireNestedActionEvents: vi.fn(),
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
		c.field('primary').boolean();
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

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
	vi.mocked(flushResponseCacheAfterCommit).mockClear();
	vi.mocked(fireNestedActionEvents).mockReset();
});

describe('the address an account is read by', () => {
	test('readPrimaryAddress takes the flagged row, then the oldest', async () => {
		tracker.on.select('directus_user_emails')
			.response({ address: 'ada@example.com' });

		await expect(new UserEmailsService({ knex: db, schema })
			.readPrimaryAddress('user-ada')).resolves.toBe('ada@example.com');

		expect(tracker.history.select).toMatchObject([{
			sql: 'select "address" from "directus_user_emails" where "user" = $1'
				+ ' order by "primary" desc, "date_created" asc, "id" asc limit $2',
			bindings: ['user-ada', 1],
		}]);
	});

	test('readPrimaryAddress is null for an account without one', async () => {
		tracker.on.select('directus_user_emails').response(undefined);

		await expect(new UserEmailsService({ knex: db, schema })
			.readPrimaryAddress('user-ada')).resolves.toBe(null);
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
				+ ' order by "primary" desc, "date_created" asc, "id" asc limit $2',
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

		await new UserEmailsService({ knex: db, schema }).createMany([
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

		await new UserEmailsService({ knex: db, schema }).createMany([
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

		await new UserEmailsService({ knex: db, schema }).createMany(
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

		await new UserEmailsService({ knex: db, schema }).createMany([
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

		await new UserEmailsService({ knex: db, schema }).createMany([sentRow]);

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
			knex: db,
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
			knex: db,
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
			knex: db,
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
			knex: db,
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
			knex: db,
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

		await new UserEmailsService({ knex: db, schema }).createMany([]);

		expect(superCreateMany.mock.calls).toStrictEqual([[[], {}]]);
		expect(tracker.history.select).toStrictEqual([]);
	});

	test('a "primary" other than a boolean is refused (point 18 A)', async () => {
		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: db, schema }).createMany([
			{ user: 'user-own', address: 'own@x.test', primary: 'false' as any },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-own', address: 'own@x.test', primary: 'false' }],
			{
				preMutationError: new InvalidPayloadError({
					reason: '"primary" must be a boolean',
				}),
			},
		]]);
	});
});

test('a "verified" other than a boolean is refused (point 18 A)', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserEmailsService({ knex: db, schema }).createMany([
		{ user: 'user-own', address: 'own@x.test', verified: 'true' as any },
	]);

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[{ user: 'user-own', address: 'own@x.test' }],
		{
			preMutationError: new InvalidPayloadError({
				reason: '"verified" must be a boolean',
			}),
		},
	]]);
});

describe('the primary address of a create (102 B)', () => {
	test('an account\'s first address is flagged primary', async () => {
		tracker.on.select('LOWER').response([]);
		tracker.on.select('directus_user_emails').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: db, schema }).createMany([
			{ user: 'user-new', address: 'new@example.com', primary: false },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-new', address: 'new@example.com', primary: true }],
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
		has its first address flagged primary (189 A)
	`, async () => {
		tracker.on.select('LOWER').response([]);
		tracker.on.select('directus_user_emails').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		const nestedUser = Object.assign(Object.create(null), { id: 'user-new' });

		await new UserEmailsService({ knex: db, schema }).createMany([
			{ user: nestedUser, address: 'new@example.com', primary: false },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: nestedUser, address: 'new@example.com', primary: true }],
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

		await new UserEmailsService({ knex: db, schema }).createMany([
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

		await new UserEmailsService({ knex: db, schema }).createMany([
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

		await new UserEmailsService({ knex: db, schema }).createMany([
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
						+ ' "primary"',
				}),
			},
		]]);
	});

	test('two addresses of one account flagged primary are refused', async () => {
		tracker.on.select('LOWER').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: db, schema }).createMany([
			{ user: 'user-own', address: 'one@example.com', primary: true },
			{ user: 'user-own', address: 'two@example.com', primary: true },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-own', address: 'one@example.com', primary: true },
				{ user: 'user-own', address: 'two@example.com', primary: true },
			],
			{
				preMutationError: new InvalidPayloadError({
					reason: 'An account flags only one of its addresses "primary"',
				}),
			},
		]]);

		expect(tracker.history.select).toHaveLength(1);
	});

	test(oneLine`
		a new address flagged primary on an account holding a primary one
		is refused (114 B)
	`, async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-own' }]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: db, schema }).createMany([
			{ user: 'user-own', address: 'new@example.com', primary: true },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-own', address: 'new@example.com', primary: true }],
			{
				preMutationError: new InvalidPayloadError({
					reason: 'An account flags only one of its addresses "primary"',
				}),
			},
		]]);

		expect(tracker.history.select[1]).toMatchObject({
			sql: 'select distinct "user" from "directus_user_emails"'
				+ ' where "user" in ($1) and "primary" = $2',
			bindings: ['user-own', true],
		});
	});

	test(oneLine`
		a new address flagged primary on an account holding no primary one
		goes through (114 B)
	`, async () => {
		tracker.on.select('LOWER').response([]);
		tracker.on.select('directus_user_emails').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: db, schema }).createMany([
			{ user: 'user-new', address: 'one@example.com', primary: true },
			{ user: 'user-new', address: 'two@example.com' },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-new', address: 'one@example.com', primary: true },
				{ user: 'user-new', address: 'two@example.com' },
			],
			{},
		]]);

		expect(tracker.history.select).toHaveLength(2);
	});

	test(oneLine`
		an address flagged primary of an account the same create inserted
		reads no account (121 A)
	`, async () => {
		tracker.on.select('LOWER').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: db, schema }).createMany(
			[{ user: 'USER-NEW', address: 'new@example.com', primary: true }],
			{ createdParentKeys: ['user-new'] },
		);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'USER-NEW', address: 'new@example.com', primary: true }],
			{ createdParentKeys: ['user-new'] },
		]]);

		expect(tracker.history.select).toHaveLength(1);
	});

	test(oneLine`
		the one unflagged address of an account the same create inserted
		is flagged primary unread (121 A)
	`, async () => {
		tracker.on.select('LOWER').response([]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: db, schema }).createMany(
			[{ user: 'user-new', address: 'new@example.com' }],
			{ createdParentKeys: ['user-new'] },
		);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-new', address: 'new@example.com', primary: true }],
			{ createdParentKeys: ['user-new'] },
		]]);

		expect(tracker.history.select).toHaveLength(1);
	});

	test(oneLine`
		an address flagged primary on a stored account holding a primary one
		is still refused next to a created account (121 A)
	`, async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-own' }]);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: db, schema }).createMany(
			[
				{ user: 'user-new', address: 'new@example.com', primary: true },
				{ user: 'user-own', address: 'own@example.com', primary: true },
			],
			{ createdParentKeys: ['user-new'] },
		);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-new', address: 'new@example.com', primary: true },
				{ user: 'user-own', address: 'own@example.com', primary: true },
			],
			{
				createdParentKeys: ['user-new'],
				preMutationError: new InvalidPayloadError({
					reason: 'An account flags only one of its addresses "primary"',
				}),
			},
		]]);

		expect(tracker.history.select[1]).toMatchObject({
			sql: 'select distinct "user" from "directus_user_emails"'
				+ ' where "user" in ($1) and "primary" = $2',
			bindings: ['user-own', true],
		});
	});
});

describe('when and by whom an address is verified (91 A\')', () => {
	test(oneLine`
		a verified create writes a mail-link identity recording both, unless it
		sends them (90 A)
	`, async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('select "id", "user", "address"').response([
			{ id: 'email-one', user: 'user-ada', address: 'One@example.com' },
			{ id: 'email-two', user: 'user-ada', address: 'two@example.com' },
		]);

		tracker.on.select('directus_user_emails')
			.response([{ user: 'user-ada' }]);

		tracker.on.update('directus_user_identities').response(1);

		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-one', 'email-two', 'email-three']);

		vi.spyOn(UserIdentitiesService.prototype, 'createOne')
			.mockResolvedValueOnce('proof-one')
			.mockResolvedValueOnce('proof-two');

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
		}).createMany([
			{ user: 'user-ada', address: 'one@example.com', verified: true },
			{
				user: 'user-ada',
				address: 'two@example.com',
				verified: true,
				date_verified: '2026-11-02T09:00:00.000Z' as any,
				user_verified: null,
			},
			{ user: 'user-ada', address: 'three@example.com' },
		]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[
				{ user: 'user-ada', address: 'one@example.com' },
				{ user: 'user-ada', address: 'two@example.com' },
				{ user: 'user-ada', address: 'three@example.com' },
			],
			{ bypassEmitAction: expect.any(Function) },
		]]);

		expect(vi.mocked(UserIdentitiesService.prototype.createOne).mock.calls)
			.toStrictEqual([
				[{
					user: 'user-ada',
					kind: 'mail-link',
					value: 'one@example.com',
					email: 'email-one',
					user_verified: 'user-admin',
				}, { bypassEmitAction: expect.any(Function) }],
				[{
					user: 'user-ada',
					kind: 'mail-link',
					value: 'two@example.com',
					email: 'email-two',
					user_verified: null,
				}, { bypassEmitAction: expect.any(Function) }],
			]);

		expect(tracker.history.update).toMatchObject([{
			sql: 'update "directus_user_identities" set "date_created" = $1'
				+ ' where "id" = $2',
			bindings: ['2026-11-02T09:00:00.000Z', 'proof-two'],
		}]);
	});

	test(oneLine`
		a verified create whose mail-link identity fails rolls its address back
		and fires no action
	`, async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('select "id", "user", "address"').response([
			{ id: 'email-one', user: 'user-ada', address: 'one@example.com' },
		]);

		tracker.on.select('directus_user_emails').response([{ user: 'user-ada' }]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockImplementation(async (_data, opts) => {
				opts!.bypassEmitAction?.({
					event: 'items.create',
					meta: { key: 'email-one' },
					context: {} as any,
				});

				return ['email-one'];
			});

		vi.spyOn(UserIdentitiesService.prototype, 'createOne')
			.mockRejectedValueOnce(new Error('connection lost'));

		await expect(new UserEmailsService({ knex: db, schema }).createMany([
			{ user: 'user-ada', address: 'one@example.com', verified: true },
		])).rejects.toStrictEqual(new Error('connection lost'));

		expect(tracker.history.transactions.map(({ state }) => state))
			.toStrictEqual(['rolled back']);

		expect(fireNestedActionEvents).not.toHaveBeenCalled();
	});

	test('a verified create fires its actions once committed', async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('select "id", "user", "address"').response([
			{ id: 'email-one', user: 'user-ada', address: 'one@example.com' },
		]);

		tracker.on.select('directus_user_emails').response([{ user: 'user-ada' }]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockImplementation(async (_data, opts) => {
				opts!.bypassEmitAction?.({
					event: 'items.create',
					meta: { key: 'email-one' },
					context: {} as any,
				});

				return ['email-one'];
			});

		vi.spyOn(UserIdentitiesService.prototype, 'createOne')
			.mockResolvedValueOnce('proof-one');

		const transactionStates: string[][] = [];

		vi.mocked(fireNestedActionEvents).mockImplementationOnce(async () => {
			transactionStates.push(
				tracker.history.transactions.map(({ state }) => state),
			);
		});

		await expect(new UserEmailsService({ knex: db, schema }).createMany([
			{ user: 'user-ada', address: 'one@example.com', verified: true },
		])).resolves.toStrictEqual(['email-one']);

		expect(transactionStates).toStrictEqual([['committed']]);

		expect(vi.mocked(fireNestedActionEvents).mock.calls).toStrictEqual([[
			[{ event: 'items.create', meta: { key: 'email-one' }, context: {} }],
		]]);
	});

	test(oneLine`
		a verified create a filter cancelled writes no identity and answers
		null
	`, async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('select "id", "user", "address"').response([
			{ id: 'email-two', user: 'user-ada', address: 'two@example.com' },
		]);

		tracker.on.select('directus_user_emails').response([{ user: 'user-ada' }]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([null, 'email-two'] as any);

		const createOne = vi.spyOn(UserIdentitiesService.prototype, 'createOne')
			.mockResolvedValue('proof-two');

		await expect(new UserEmailsService({ knex: db, schema }).createMany(
			[
				{ user: 'user-ada', address: 'one@example.com', verified: true },
				{ user: 'user-ada', address: 'two@example.com', verified: true },
			],
			{ allowFilterCancel: true },
		)).resolves.toStrictEqual([null, 'email-two']);

		expect(createOne.mock.calls.map(([identityRow]) => identityRow))
			.toStrictEqual([{
				user: 'user-ada',
				kind: 'mail-link',
				value: 'two@example.com',
				email: 'email-two',
				user_verified: null,
			}]);
	});

	test(oneLine`
		a verified create in its caller's transaction writes the identity under
		the caller's options
	`, async () => {
		tracker.on.select('LOWER').response([]);

		tracker.on.select('select "id", "user", "address"').response([
			{ id: 'email-one', user: 'user-ada', address: 'one@example.com' },
		]);

		tracker.on.select('directus_user_emails').response([{ user: 'user-ada' }]);

		vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue(['email-one']);

		vi.spyOn(UserIdentitiesService.prototype, 'createOne')
			.mockResolvedValueOnce('proof-one');

		const bypassEmitAction = vi.fn();

		await db.transaction(async (trx) => {
			await new UserEmailsService({ knex: trx, schema }).createMany(
				[{ user: 'user-ada', address: 'one@example.com', verified: true }],
				{
					autoPurgeCache: false,
					autoPurgeSystemCache: false,
					bypassEmitAction,
					emitEvents: false,
				},
			);
		});

		expect(vi.mocked(UserIdentitiesService.prototype.createOne).mock.calls)
			.toStrictEqual([[
				{
					user: 'user-ada',
					kind: 'mail-link',
					value: 'one@example.com',
					email: 'email-one',
					user_verified: null,
				},
				{ autoPurgeCache: false, bypassEmitAction, emitEvents: false },
			]]);
	});

	test.each([
		[
			{
				user: 'user-ann',
				address: 'ann@example.com',
				verified: false,
				date_verified: '2026-11-02T09:00:00.000Z' as any,
			},
			'An unverified address holds no "date_verified"',
		],
		[
			{
				user: 'user-ann',
				address: 'ann@example.com',
				date_verified: null,
				user_verified: 'user-admin',
			},
			'An unverified address holds no "user_verified"',
		],
	])('the create of %j is refused (92 C): %s', async (sentRow, reason) => {
		const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: db, schema }).createMany([sentRow]);

		expect(superCreateMany.mock.calls).toStrictEqual([[
			[{ user: 'user-ann', address: 'ann@example.com' }],
			{ preMutationError: new InvalidPayloadError({ reason }) },
		]]);

		expect(tracker.history.select).toStrictEqual([]);
	});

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

describe('a user\'s update writes "primary" only (point 6 C)', () => {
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

	test('a "primary" sent as a string is refused (point 18 A)', async () => {
		const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue([]);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', role: null } as any,
		}).updateGroups([
			{ keys: ['email-own'], data: { primary: 'false' as any } },
		]);

		expect(superUpdateGroups.mock.calls).toStrictEqual([[
			[{ keys: ['email-own'], data: { primary: 'false' } }],
			{
				preMutationErrorsByKey: new Map([[
					'email-own',
					new InvalidPayloadError({ reason: '"primary" must be a boolean' }),
				]]),
			},
		]]);
	});

	test('a write of "primary" goes through', async () => {
		const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue(['email-own']);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', role: null } as any,
		}).updateGroups([
			{ keys: ['email-own'], data: { id: 'email-own', primary: true } },
		]);

		expect(superUpdateGroups.mock.calls).toStrictEqual([[
			[{ keys: ['email-own'], data: { id: 'email-own', primary: true } }],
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

		const service = new UserEmailsService({ knex: db, schema });

		await service.createMany([
			{ user: 'user-own', address: 'new@example.com' },
		]);

		expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls)
			.toStrictEqual([[db, service.cache, {}]]);
	});

	test.each([
		{ address: 'new@example.com' },
		{ primary: true },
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
			{ keys: ['email-own'], data: { user_verified: 'user-admin' } as any },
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

describe('the primary flag an update moves (rule 17 A)', () => {
	test('an update flagging nothing reads nothing', async () => {
		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[
				{ keys: ['email-one'], data: { address: 'one@example.com' } },
				// 101 A: the api's own unflag replaces a row, never checked
				{ keys: ['email-two'], data: { primary: false } },
			],
			db,
		);

		expect(tracker.history.select).toStrictEqual([]);
	});

	test('an address flagged primary unflags the account\'s others', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: true, proven: true },
			{ id: 'email-two', user: 'user-own', primary: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue(['email-one']);

		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[{ keys: ['email-two'], data: { primary: true } }],
			db,
		);

		expect(updateMany.mock.calls).toStrictEqual([
			[['email-one'], { primary: false }],
		]);

		expect(updateMany.mock.contexts[0]).toMatchObject({ accountability: null });

		expect(tracker.history.select).toMatchObject([{
			sql: 'select "id", "user", "primary", EXISTS (select 1'
				+ ' from "directus_user_identities"'
				+ ' where "directus_user_identities"."email"'
				+ ' = "directus_user_emails"."id") AS "proven"'
				+ ' from "directus_user_emails" where "user" in'
				+ ' (select "user" from "directus_user_emails" where "id" in ($1))'
				+ ' order by "date_created" asc, "id" asc',
			bindings: ['email-two'],
		}]);
	});

	test('the primary address flagged again unflags none', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: true, proven: true },
			{ id: 'email-two', user: 'user-own', primary: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue([]);

		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[{ keys: ['email-one'], data: { primary: true } }],
			db,
		);

		expect(updateMany).not.toHaveBeenCalled();
	});

	test('two addresses of one account flagged at once are refused', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: true, proven: true },
			{ id: 'email-two', user: 'user-own', primary: false, proven: true },
			{ id: 'email-three', user: 'user-own', primary: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue([]);

		await expect(new UserEmailsService({ knex: db, schema })[
			'validateGroupsToUpdate'
		](
			[{ keys: ['email-two', 'email-three'], data: { primary: true } }],
			db,
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'An account flags only one of its addresses "primary"',
		}));

		expect(updateMany).not.toHaveBeenCalled();
	});

	test('an admin unflagging the primary address is refused (102 B)', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: true, proven: true },
			{ id: 'email-two', user: 'user-own', primary: false, proven: true },
		]);

		await expect(new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
		})['validateGroupsToUpdate'](
			[{ keys: ['email-one'], data: { primary: false } }],
			db,
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The address "email-one" is the account\'s primary address:'
				+ ' flag another one primary instead',
		}));
	});

	test('an admin hands the flag over in one write', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: true, proven: true },
			{ id: 'email-two', user: 'user-own', primary: false, proven: true },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue(['email-one']);

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
		})['validateGroupsToUpdate'](
			[
				{ keys: ['email-one'], data: { primary: false } },
				{ keys: ['email-two'], data: { primary: true } },
			],
			db,
		);

		expect(updateMany.mock.calls).toStrictEqual([
			[['email-one'], { primary: false }],
		]);

		expect(tracker.history.select[0]!.bindings)
			.toStrictEqual(['email-two', 'email-one']);
	});

	test.each([
		{
			accountRows: [
				{ id: 'email-old', user: 'user-own', primary: true, proven: false },
				{ id: 'email-own', user: 'user-own', primary: false, proven: false },
			],
			situation: 'a later address of an account verifying none',
		},
		{
			accountRows: [
				{ id: 'email-own', user: 'user-own', primary: false, proven: false },
				{ id: 'email-new', user: 'user-own', primary: true, proven: true },
			],
			situation: 'the oldest address of an account verifying another',
		},
	])('$situation is refused primary while unverified (82 A\')', async ({
		accountRows,
	}) => {
		tracker.on.select('directus_user_emails').response(accountRows);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue([]);

		await expect(new UserEmailsService({ knex: db, schema })[
			'validateGroupsToUpdate'
		](
			[{ keys: ['email-own'], data: { primary: true } }],
			db,
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The address "email-own" is not verified',
		}));

		expect(updateMany).not.toHaveBeenCalled();
	});

	test('the oldest address of an account verifying none is taken', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-own', user: 'user-own', primary: false, proven: false },
			{ id: 'email-new', user: 'user-own', primary: true, proven: false },
		]);

		const updateMany = vi.spyOn(UserEmailsService.prototype, 'updateMany')
			.mockResolvedValue(['email-new']);

		await new UserEmailsService({ knex: db, schema })['validateGroupsToUpdate'](
			[{ keys: ['email-own'], data: { primary: true } }],
			db,
		);

		expect(updateMany.mock.calls).toStrictEqual([
			[['email-new'], { primary: false }],
		]);
	});
});

describe('updateAccountEmail (point 6 C)', () => {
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
			{ primary: 'false' as any },
			'"primary" must be a boolean',
		],
	])('refuses %j unread: %s', async (sentData, reason) => {
		await expect(new UserEmailsService({ knex: db, schema })
			.updateAccountEmail('user-own', 'email-one', sentData as any))
			.rejects.toStrictEqual(new InvalidPayloadError({ reason }));

		expect(tracker.history.select).toStrictEqual([]);
	});

	test('refuses an address of another account', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: true },
		]);

		await expect(new UserEmailsService({ knex: db, schema })
			.updateAccountEmail('user-own', 'email-nine', { primary: true }))
			.rejects.toStrictEqual(new ForbiddenError({
				reason: 'The address "email-nine" isn\'t one of the account\'s',
			}));

		expect(tracker.history.select).toMatchObject([{
			sql: 'select "id", "user", "primary" from "directus_user_emails"'
				+ ' where "user" = $1 for update',
			bindings: ['user-own'],
		}]);
	});

	test('flags an own address, its uuid in any case', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: true },
			{ id: 'email-two', user: 'user-own', primary: false },
		]);

		const updateOne = vi.spyOn(UserEmailsService.prototype, 'updateOne')
			.mockResolvedValue('email-two');

		await new UserEmailsService({
			knex: db,
			schema,
			accountability: { user: 'user-own', role: null } as any,
		}).updateAccountEmail('user-own', 'EMAIL-TWO', { primary: true });

		expect(updateOne.mock.calls).toStrictEqual([
			['EMAIL-TWO', { primary: true }],
		]);

		expect(updateOne.mock.contexts[0]).toMatchObject({ accountability: null });
	});

	test('refuses unflagging the primary address (101 A)', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: false },
			{ id: 'email-two', user: 'user-own', primary: true },
		]);

		const updateOne = vi.spyOn(UserEmailsService.prototype, 'updateOne')
			.mockResolvedValue('email-two');

		await expect(new UserEmailsService({ knex: db, schema })
			.updateAccountEmail('user-own', 'email-two', { primary: false }))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'The address "email-two" is the account\'s primary address:'
					+ ' flag another one primary instead',
			}));

		expect(updateOne).not.toHaveBeenCalled();
	});

	test('writes nothing for an empty payload on an own address', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: true },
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
			sql: 'select "session"."token" from "directus_sessions" as "session"'
				+ ' inner join "directus_sessions" as "proof"'
				+ ' on "proof"."login_id" = "session"."login_id"'
				+ ' where "session"."token" = $1 and "session"."user" = $2'
				+ ' and "session"."expires" >= $3'
				+ ' and "proof"."last_reauthentication" >= $4 limit $5',
		}]);
	});

	test('refuses an address of another account', async () => {
		tracker.on.select('directus_user_emails').response([
			{ id: 'email-one', user: 'user-own', primary: true },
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
			{ id: 'email-one', user: 'user-own', primary: true },
			{ id: 'email-two', user: 'user-own', primary: false },
		]);

		const deleteOne = vi.spyOn(UserEmailsService.prototype, 'deleteOne')
			.mockResolvedValue('email-two');

		await new UserEmailsService({ knex: db, schema })
			.removeAccountEmail('user-own', 'email-two');

		expect(deleteOne.mock.calls).toStrictEqual([['email-two']]);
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
				primary: true,
				address: 'own@example.com',
			},
			{
				id: 'email-two',
				user: 'user-own',
				primary: false,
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
					primary: true,
					address: 'own@example.com',
				},
				{
					id: 'email-other',
					user: 'user-other',
					primary: true,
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
				sql: 'select "id", "user", "primary", "address"'
					+ ' from "directus_user_emails" where "user" in'
					+ ' (select "user" from "directus_user_emails"'
					+ ' where "id" in ($1)) for update',
				bindings: [deletedKey],
			}]);
		},
	);

	test.each(['email-one', 'EMAIL-ONE'])(
		'the account\'s primary address is refused (101 A): %s',
		async (deletedKey) => {
			tracker.on.select('directus_user_emails').response([
				{
					id: 'email-one',
					user: 'user-own',
					primary: true,
					address: 'own@example.com',
				},
				{
					id: 'email-two',
					user: 'user-own',
					primary: false,
					address: 'two@example.com',
				},
			]);

			await expect(new UserEmailsService({ knex: db, schema })[
				'validateKeysToDelete'
			]([deletedKey], {}, db)).rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'The address "email-one" is the account\'s primary address:'
					+ ' flag another one primary first',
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
				primary: true,
				address: 'own@example.com',
			},
			{
				id: 'email-two',
				user: 'user-own',
				primary: false,
				address: 'two@example.com',
			},
		]);

		const createEvents = vi.spyOn(AuthEventsService.prototype, 'createMany')
			.mockResolvedValue([1]);

		vi.spyOn(UserIdentitiesService.prototype, 'deleteByQuery')
			.mockResolvedValue(['proof-two']);

		await new UserEmailsService({ knex: db, schema })['validateKeysToDelete'](
			['email-two'],
			{},
			db,
		);

		// The mail-link identity proving it goes with it, an SSO one stays
		expect(vi.mocked(UserIdentitiesService.prototype.deleteByQuery).mock.calls)
			.toStrictEqual([[{
				filter: {
					email: { _in: ['email-two'] },
					kind: { _eq: 'mail-link' },
				},
				limit: -1,
			}]]);

		expect(createEvents.mock.calls).toStrictEqual([[[{
			event: 'address_remove',
			address: 'two@example.com',
			from_user: 'user-own',
			to_user: null,
			date: new Date('2026-12-03T10:00:00.000Z'),
		}]]]);
	});
});
