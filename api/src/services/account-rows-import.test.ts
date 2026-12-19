import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability, MutationOptions } from '@directus/types';
import { oneLine } from '@directus/utils';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ItemsService } from './items.js';
import { UsersService } from './users.js';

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
	.collection('directus_users', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('first_name').string();
		c.field('password').string();
		c.field('token').string();
		c.field('tfa_secret').string();
		c.field('status').string();
		c.field('emails').o2m('directus_user_emails', 'user');
		c.field('identities').o2m('directus_user_identities', 'user');
	})
	.collection('directus_user_emails', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('address').string();
		c.field('primary').boolean();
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
		c.field('date_created').timestamp();
		c.field('user_verified').uuid();
		c.field('auth_data').json();
		c.field('user_info').json();
		c.field('scope').text();
	})
	.build();

const db = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(db);

const adminService = new UsersService({
	knex: db,
	schema,
	accountability: {
		admin: true,
		user: 'ad000000-0000-4000-8000-000000000000',
	} as Accountability,
});

beforeEach(() => {
	vi.spyOn(ItemsService.prototype, 'createMany').mockResolvedValue(['ada']);
	vi.spyOn(ItemsService.prototype, 'updateGroups').mockResolvedValue(['ada']);
});

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
});

/** Ada holds one address, proved by a mail-link and a Google identity */
function storeAdaRows(): void {
	tracker.on.select('"directus_user_emails"').response([{
		id: 'e0000000-0000-4000-8000-000000000001',
		user: 'ada00000-0000-4000-8000-000000000000',
		address: 'ada@x.io',
		primary: true,
		date_created: new Date('2026-01-01T00:00:00.000Z'),
	}]);

	tracker.on.select('"directus_user_identities"').response([
		{
			id: '1d000000-0000-4000-8000-000000000001',
			user: 'ada00000-0000-4000-8000-000000000000',
			kind: 'mail-link',
			value: 'e0000000-0000-4000-8000-000000000001',
			email: 'e0000000-0000-4000-8000-000000000001',
			date_created: new Date('2026-01-02T00:00:00.000Z'),
			user_verified: null,
			auth_data: null,
			user_info: null,
			scope: null,
		},
		{
			id: '1d000000-0000-4000-8000-000000000002',
			user: 'ada00000-0000-4000-8000-000000000000',
			kind: 'google',
			value: 'g-1',
			email: 'e0000000-0000-4000-8000-000000000001',
			date_created: new Date('2026-01-03T00:00:00.000Z'),
			user_verified: null,
			auth_data: null,
			user_info: { name: 'Ada', locale: 'en' },
			scope: 'openid',
		},
	]);
}

/** Ada's mail-link identity proves her first address, Google her second one */
function storeAdaAddresses(): void {
	tracker.on.select('"directus_user_emails"').response([
		{
			id: 'e0000000-0000-4000-8000-000000000001',
			user: 'ada00000-0000-4000-8000-000000000000',
			address: 'ada@x.io',
			primary: true,
		},
		{
			id: 'e0000000-0000-4000-8000-000000000002',
			user: 'ada00000-0000-4000-8000-000000000000',
			address: 'ada@gmail.com',
			primary: false,
		},
	]);

	tracker.on.select('"directus_user_identities"').response([
		{
			id: '1d000000-0000-4000-8000-000000000001',
			user: 'ada00000-0000-4000-8000-000000000000',
			kind: 'mail-link',
			value: 'e0000000-0000-4000-8000-000000000001',
			email: 'e0000000-0000-4000-8000-000000000001',
		},
		{
			id: '1d000000-0000-4000-8000-000000000002',
			user: 'ada00000-0000-4000-8000-000000000000',
			kind: 'google',
			value: 'g-1',
			email: 'e0000000-0000-4000-8000-000000000002',
		},
	]);
}

describe('an admin sends an account it exported (247 C)', () => {
	test('every row stored as sent is left unwritten', async () => {
		storeAdaRows();

		const opts: MutationOptions = {};

		await adminService.updateMany(['ada00000-0000-4000-8000-000000000000'], {
			first_name: 'Ada',
			emails: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada@x.io',
				primary: true,
				date_created: '2026-01-01T00:00:00.000Z',
				identities: [
					{
						id: '1d000000-0000-4000-8000-000000000001',
						kind: 'mail-link',
						value: 'e0000000-0000-4000-8000-000000000001',
						date_created: '2026-01-02T00:00:00.000Z',
					},
					'1d000000-0000-4000-8000-000000000002',
				],
			}],
			identities: [
				'1d000000-0000-4000-8000-000000000001',
				{
					id: '1D000000-0000-4000-8000-000000000002',
					user: 'ada00000-0000-4000-8000-000000000000',
					kind: 'google',
					value: 'g-1',
					email: 'e0000000-0000-4000-8000-000000000001',
					date_created: '2026-01-03T00:00:00.000Z',
					user_verified: null,
					auth_data: null,
					user_info: { locale: 'en', name: 'Ada' },
					scope: 'openid',
				},
			],
		}, opts);

		expect(opts.preMutationErrorsByKey).toBe(undefined);

		expect(vi.mocked(ItemsService.prototype.updateGroups).mock.calls[0]![0])
			.toStrictEqual([{
				keys: ['ada00000-0000-4000-8000-000000000000'],
				data: { first_name: 'Ada' },
			}]);
	});

	test('rows sent as alterations are left unwritten as well', async () => {
		storeAdaRows();

		const opts: MutationOptions = {};

		await adminService.updateMany(['ada00000-0000-4000-8000-000000000000'], {
			emails: {
				create: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					address: 'ada@x.io',
				}],
			},
			identities: {
				update: [{
					id: '1d000000-0000-4000-8000-000000000002',
					scope: 'openid',
				}],
			},
		}, opts);

		expect(opts.preMutationErrorsByKey).toBe(undefined);

		expect(vi.mocked(ItemsService.prototype.updateGroups).mock.calls[0]![0])
			.toStrictEqual([{
				keys: ['ada00000-0000-4000-8000-000000000000'],
				data: {},
			}]);
	});

	test.each([
		[
			'address',
			{ emails: { update: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				address: 'eve@x.io',
			}] } },
		],
		[
			'date_created',
			{ emails: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				address: 'ada@x.io',
				date_created: '2025-01-01T00:00:00.000Z',
			}] },
		],
		[
			'value',
			{ identities: { update: [{
				id: '1d000000-0000-4000-8000-000000000002',
				kind: 'google',
				value: 'g-2',
			}] } },
		],
		[
			'user_info',
			{ identities: { create: [{
				id: '1d000000-0000-4000-8000-000000000002',
				user_info: { name: 'Eve' },
			}] } },
		],
		[
			'user',
			{ identities: { update: [{
				id: '1d000000-0000-4000-8000-000000000002',
				user: 'b0b00000-0000-4000-8000-000000000000',
			}] } },
		],
		[
			'user_verified',
			{ emails: { update: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				identities: [
					{
						id: '1d000000-0000-4000-8000-000000000001',
						user_verified: 'ada00000-0000-4000-8000-000000000000',
					},
					'1d000000-0000-4000-8000-000000000002',
				],
			}] } },
		],
	])('a stored row sent with another %s is refused', async (
		changedKey,
		userPayload,
	) => {
		storeAdaRows();

		const opts: MutationOptions = {};

		await adminService.updateMany(
			['ada00000-0000-4000-8000-000000000000'],
			userPayload,
			opts,
		);

		expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
			'ada00000-0000-4000-8000-000000000000',
			new InvalidPayloadError({
				reason: `You can't change the "${changedKey}" value manually`,
			}),
		]]));
	});

	test.each([
		[
			'The address "e0000000-0000-4000-8000-000000000001"',
			{ emails: { create: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				address: 'ada@x.io',
			}] } },
		],
		[
			'The identity "1d000000-0000-4000-8000-000000000002"',
			{ identities: { create: [{
				id: '1d000000-0000-4000-8000-000000000002',
				kind: 'google',
				value: 'g-1',
			}] } },
		],
		[
			'The identity "1d000000-0000-4000-8000-000000000009"',
			{ identities: { update: [{
				id: '1d000000-0000-4000-8000-000000000009',
				kind: 'google',
			}] } },
		],
	])('%s of another account, or of none, is refused', async (
		namedRow,
		userPayload,
	) => {
		storeAdaRows();

		const opts: MutationOptions = {};

		await adminService.updateMany(
			['b0b00000-0000-4000-8000-000000000000'],
			userPayload,
			opts,
		);

		expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
			'b0b00000-0000-4000-8000-000000000000',
			new ForbiddenError({ reason: `${namedRow} isn't one of the account's` }),
		]]));
	});

	test(oneLine`
		rows stored nowhere are created with their id and columns, an identity
		sent under its address and the account once
	`, async () => {
		storeAdaRows();

		const opts: MutationOptions = {};

		await adminService.updateMany(['ada00000-0000-4000-8000-000000000000'], {
			emails: { create: [{
				id: 'e0000000-0000-4000-8000-000000000002',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'work@x.io',
				primary: false,
				date_created: '2026-02-01T00:00:00.000Z',
				identities: [{
					id: '1d000000-0000-4000-8000-000000000003',
					kind: 'github',
					value: 'h-1',
					date_created: '2026-02-02T00:00:00.000Z',
				}],
			}] },
			identities: { create: [{
				id: '1d000000-0000-4000-8000-000000000003',
				email: 'e0000000-0000-4000-8000-000000000002',
				kind: 'github',
				scope: 'repo',
				user_info: { name: 'Ada' },
			}] },
		}, opts);

		expect(opts.preMutationErrorsByKey).toBe(undefined);

		expect(vi.mocked(ItemsService.prototype.updateGroups).mock.calls[0]![0])
			.toStrictEqual([{
				keys: ['ada00000-0000-4000-8000-000000000000'],
				data: {
					emails: { create: [{
						id: 'e0000000-0000-4000-8000-000000000002',
						address: 'work@x.io',
						primary: false,
						date_created: '2026-02-01T00:00:00.000Z',
					}] },
					identities: { create: [{
						id: '1d000000-0000-4000-8000-000000000003',
						email: 'e0000000-0000-4000-8000-000000000002',
						kind: 'github',
						scope: 'repo',
						user_info: { name: 'Ada' },
						value: 'h-1',
						date_created: '2026-02-02T00:00:00.000Z',
					}] },
				},
			}]);
	});

	test.each([
		[
			'The identity "1d000000-0000-4000-8000-000000000003" is sent twice'
			+ ' with two "value" values',
			{
				emails: { update: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					identities: [
						'1d000000-0000-4000-8000-000000000001',
						'1d000000-0000-4000-8000-000000000002',
						{
							id: '1d000000-0000-4000-8000-000000000003',
							kind: 'github',
							value: 'h-1',
						},
					],
				}] },
				identities: { create: [{
					id: '1d000000-0000-4000-8000-000000000003',
					kind: 'github',
					value: 'h-2',
				}] },
			},
		],
		[
			'The "email" of a nested identity is the address holding it, not'
			+ ' "e0000000-0000-4000-8000-000000000009"',
			{ emails: { update: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				identities: [{
					kind: 'github',
					value: 'h-1',
					email: 'e0000000-0000-4000-8000-000000000009',
				}],
			}] } },
		],
		[
			'The "user" of a nested address is the account holding it, not'
			+ ' "b0b00000-0000-4000-8000-000000000000"',
			{ emails: { create: [{
				address: 'work@x.io',
				user: 'b0b00000-0000-4000-8000-000000000000',
			}] } },
		],
		[
			'The "user" of a nested address is the account holding it, not'
			+ ' {"id":"ada00000-0000-4000-8000-000000000000","first_name":"Eve"}',
			{ emails: { create: [{
				address: 'work@x.io',
				user: {
					id: 'ada00000-0000-4000-8000-000000000000',
					first_name: 'Eve',
				},
			}] } },
		],
		[
			'A new address takes no "scope"',
			{ emails: { create: [{ address: 'work@x.io', scope: 'openid' }] } },
		],
		[
			'An account flags only one of its addresses "primary"',
			{ emails: [
				{ id: 'e0000000-0000-4000-8000-000000000001', primary: true },
				{ address: 'work@x.io', primary: true },
			] },
		],
		// What removing the identity from the address's list would write
		[
			'You can\'t change the "email" value manually',
			{ emails: { update: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				identities: ['1d000000-0000-4000-8000-000000000001'],
			}] } },
		],
	])('%s', async (refusalReason, userPayload) => {
		storeAdaRows();

		const opts: MutationOptions = {};

		await adminService.updateMany(
			['ada00000-0000-4000-8000-000000000000'],
			userPayload,
			opts,
		);

		expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
			'ada00000-0000-4000-8000-000000000000',
			new InvalidPayloadError({ reason: refusalReason }),
		]]));
	});

	test('a list leaving a stored identity out removes it, as before', async () => {
		storeAdaRows();

		const opts: MutationOptions = {};

		await adminService.updateMany(['ada00000-0000-4000-8000-000000000000'], {
			emails: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				identities: ['1d000000-0000-4000-8000-000000000001'],
			}],
			identities: ['1d000000-0000-4000-8000-000000000001'],
		}, opts);

		expect(opts.preMutationErrorsByKey).toBe(undefined);

		expect(vi.mocked(ItemsService.prototype.updateGroups).mock.calls[0]![0])
			.toStrictEqual([{
				keys: ['ada00000-0000-4000-8000-000000000000'],
				data: {
					identities: { delete: ['1d000000-0000-4000-8000-000000000002'] },
				},
			}]);
	});

	test.each([
		[
			'1d000000-0000-4000-8000-000000000002',
			{
				emails: ['e0000000-0000-4000-8000-000000000001'],
				identities: [
					'1d000000-0000-4000-8000-000000000001',
					{
						id: '1d000000-0000-4000-8000-000000000002',
						email: 'e0000000-0000-4000-8000-000000000002',
					},
				],
			},
		],
		[
			'1d000000-0000-4000-8000-000000000002',
			{
				emails: { delete: ['E0000000-0000-4000-8000-000000000002'] },
				identities: { update: [{
					id: '1d000000-0000-4000-8000-000000000002',
					scope: 'openid',
				}] },
			},
		],
		[
			'1d000000-0000-4000-8000-000000000002',
			{
				emails: { delete: ['e0000000-0000-4000-8000-000000000002'] },
				identities: [
					'1d000000-0000-4000-8000-000000000001',
					'1d000000-0000-4000-8000-000000000002',
				],
			},
		],
		[
			'h-1',
			{
				emails: { delete: ['e0000000-0000-4000-8000-000000000002'] },
				identities: { create: [{
					kind: 'github',
					value: 'h-1',
					email: 'e0000000-0000-4000-8000-000000000002',
				}] },
			},
		],
		[
			'mail-link',
			{
				emails: { delete: ['e0000000-0000-4000-8000-000000000002'] },
				identities: { create: [{
					kind: 'mail-link',
					email: 'e0000000-0000-4000-8000-000000000002',
				}] },
			},
		],
	])(oneLine`
		the identity %s is refused when it stays on an address the payload
		removes (304 A): %j
	`, async (identityName, userPayload) => {
		storeAdaAddresses();

		const opts: MutationOptions = {};

		await adminService.updateMany(
			['ada00000-0000-4000-8000-000000000000'],
			userPayload,
			opts,
		);

		expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
			'ada00000-0000-4000-8000-000000000000',
			new InvalidPayloadError({
				reason: `The identity "${identityName}" points at the address`
					+ ' "e0000000-0000-4000-8000-000000000002", which the payload'
					+ ' removes',
			}),
		]]));
	});

	test.each([
		[
			{
				emails: ['e0000000-0000-4000-8000-000000000001'],
				identities: ['1d000000-0000-4000-8000-000000000001'],
			},
			{
				emails: { delete: ['e0000000-0000-4000-8000-000000000002'] },
				identities: { delete: ['1d000000-0000-4000-8000-000000000002'] },
			},
		],
		[
			{ emails: ['e0000000-0000-4000-8000-000000000001'] },
			{ emails: { delete: ['e0000000-0000-4000-8000-000000000002'] } },
		],
	])(oneLine`
		an address leaves with its identities, removed or unnamed (304 A): %j
	`, async (userPayload, writtenPayload) => {
		storeAdaAddresses();

		const opts: MutationOptions = {};

		await adminService.updateMany(
			['ada00000-0000-4000-8000-000000000000'],
			userPayload,
			opts,
		);

		expect(opts.preMutationErrorsByKey).toBe(undefined);

		expect(vi.mocked(ItemsService.prototype.updateGroups).mock.calls[0]![0])
			.toStrictEqual([{
				keys: ['ada00000-0000-4000-8000-000000000000'],
				data: writtenPayload,
			}]);
	});

	test(oneLine`
		computed fields, a null password and TFA secret change nothing
	`, async () => {
		storeAdaRows();

		tracker.on.select('"directus_users"').response([
			{ password: null, tfa_secret: null },
		]);

		const opts: MutationOptions = {};

		await adminService.updateMany(['ada00000-0000-4000-8000-000000000000'], {
			first_name: 'Ada',
			primary_email: 'ada@x.io',
			primary_identifier: 'ada@x.io',
			password: null,
			tfa_secret: null,
		}, opts);

		expect(opts.preMutationErrorsByKey).toBe(undefined);

		expect(vi.mocked(ItemsService.prototype.updateGroups).mock.calls[0]![0])
			.toStrictEqual([{
				keys: ['ada00000-0000-4000-8000-000000000000'],
				data: { first_name: 'Ada' },
			}]);
	});

	test.each([
		[
			{ primary_email: 'eve@x.io' },
			'"primary_email" of "directus_users" is computed from the addresses and'
			+ ' the identities: write those instead',
		],
		[
			{ tfa_secret: null },
			'You can\'t change the "tfa_secret" value manually',
		],
		[
			{ tfa_secret: 'another-secret' },
			'You can\'t change the "tfa_secret" value manually',
		],
	])('%j changes a stored account and is refused', async (
		userPayload,
		refusalReason,
	) => {
		storeAdaRows();

		tracker.on.select('"directus_users"').response([
			{ password: 'hash', tfa_secret: 'stored-secret' },
		]);

		const opts: MutationOptions = {};

		await adminService.updateMany(
			['ada00000-0000-4000-8000-000000000000'],
			userPayload,
			opts,
		);

		expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
			'ada00000-0000-4000-8000-000000000000',
			new InvalidPayloadError({ reason: refusalReason }),
		]]));
	});

	test('a password cleared is still written', async () => {
		tracker.on.select('"directus_users"').response([
			{ password: 'hash', tfa_secret: null },
		]);

		await adminService.updateMany(
			['ada00000-0000-4000-8000-000000000000'],
			{ password: null },
		);

		expect(vi.mocked(ItemsService.prototype.updateGroups).mock.calls[0]![0])
			.toStrictEqual([{
				keys: ['ada00000-0000-4000-8000-000000000000'],
				data: { password: null },
			}]);
	});
});

describe('an admin creates an account it exported (247 C)', () => {
	test('its rows keep their ids, the identity names its address', async () => {
		tracker.on.select('"directus_user_emails"').response([]);
		tracker.on.select('"directus_user_identities"').response([]);

		const opts: MutationOptions = {};

		await adminService.createOne({
			id: 'ada00000-0000-4000-8000-000000000000',
			primary_email: 'ada@x.io',
			primary_identifier: 'ada@x.io',
			emails: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada@x.io',
				primary: true,
				identities: [{
					id: '1d000000-0000-4000-8000-000000000002',
					kind: 'google',
					value: 'g-1',
				}],
			}],
		}, opts);

		expect(opts.preMutationError).toBe(undefined);

		expect(vi.mocked(ItemsService.prototype.createMany).mock.calls[0]![0])
			.toStrictEqual([{
				id: 'ada00000-0000-4000-8000-000000000000',
				emails: { create: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					address: 'ada@x.io',
					primary: true,
				}] },
				identities: { create: [{
					id: '1d000000-0000-4000-8000-000000000002',
					kind: 'google',
					value: 'g-1',
					email: 'e0000000-0000-4000-8000-000000000001',
				}] },
			}]);
	});

	test.each([
		[
			new ForbiddenError({
				reason: 'The address "e0000000-0000-4000-8000-000000000001" isn\'t'
					+ ' one of the account\'s',
			}),
			{ emails: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				address: 'ada@x.io',
			}] },
		],
		[
			new ForbiddenError({
				reason: 'The identity "1d000000-0000-4000-8000-000000000009" isn\'t'
					+ ' one of the account\'s',
			}),
			{ identities: ['1d000000-0000-4000-8000-000000000009'] },
		],
		[
			new InvalidPayloadError({
				reason: 'The "user" of a nested identity is the account holding it,'
					+ ' not "ada00000-0000-4000-8000-000000000000"',
			}),
			{ identities: [{
				user: 'ada00000-0000-4000-8000-000000000000',
				kind: 'github',
				value: 'h-1',
			}] },
		],
	])('%s', async (refusal, userPayload) => {
		storeAdaRows();

		const opts: MutationOptions = {};

		await adminService.createOne(userPayload, opts);

		expect(opts.preMutationError).toStrictEqual(refusal);
	});
});

describe('a masked secret is no value to store (247 C)', () => {
	test.each(['password', 'token', 'tfa_secret'])(
		'a masked %s is refused on create and update',
		async (secretField) => {
			const createOpts: MutationOptions = {};
			const updateOpts: MutationOptions = {};

			await adminService.createOne({
				emails: [{ address: 'ada@x.io' }],
				[secretField]: '**********',
			}, createOpts);

			await adminService.updateMany(
				['ada00000-0000-4000-8000-000000000000'],
				{ [secretField]: '**********' },
				updateOpts,
			);

			const maskRefusal = new InvalidPayloadError({
				reason: `"${secretField}" holds the mask of a secret, not its value:`
					+ ' leave it out',
			});

			expect(createOpts.preMutationError).toStrictEqual(maskRefusal);

			expect(updateOpts.preMutationErrorsByKey).toStrictEqual(new Map([[
				'ada00000-0000-4000-8000-000000000000',
				maskRefusal,
			]]));
		},
	);

	test('a masked auth_data is refused on a stored identity', async () => {
		storeAdaRows();

		const opts: MutationOptions = {};

		await adminService.updateMany(['ada00000-0000-4000-8000-000000000000'], {
			identities: { update: [{
				id: '1d000000-0000-4000-8000-000000000002',
				auth_data: '**********',
			}] },
		}, opts);

		expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
			'ada00000-0000-4000-8000-000000000000',
			new InvalidPayloadError({
				reason: '"auth_data" holds the mask of a secret, not its value:'
					+ ' leave it out',
			}),
		]]));
	});
});
