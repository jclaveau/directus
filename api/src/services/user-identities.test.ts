import {
	InvalidPayloadError,
	ReauthenticationRequiredError,
	RecordNotUniqueError,
} from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import { oneLine } from '@directus/utils';
import { FailedValidationError } from '@directus/validation';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import { ItemsService } from './items.js';
import {
	EmailHeldByAnotherAccountError,
	EmailHeldByThisAccountError,
	UserIdentitiesService,
} from './user-identities.js';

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
	.collection('directus_user_identities', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('kind').string();
		c.field('value').string();
		c.field('primary').boolean();
	})
	.build();

const db = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
	vi.mocked(flushResponseCacheAfterCommit).mockClear();
});

test(oneLine`
	an add from a session that proved nothing lately is refused first (157 A)
`, async () => {
	tracker.on.select('directus_sessions').response(undefined);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-ada', session: 'session-ada' } as any,
	}).addEmailIdentity('user-ada', 'taken@x.test'))
		.rejects.toStrictEqual(new ReauthenticationRequiredError());

	expect(tracker.history.select).toMatchObject([
		{
			sql: oneLine`
				select "token" from "directus_sessions"
				where "token" = $1 and "user" = $2 and "expires" >= $3
				and "last_reauthentication" >= $4 limit $5
			`,
		},
	]);
});

test(oneLine`
	a remove from a session that proved nothing lately is refused (157 A)
`, async () => {
	tracker.on.select('directus_sessions').response(undefined);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-ada', session: 'session-ada' } as any,
	}).removeAccountIdentity('user-ada', 'identity-7'))
		.rejects.toStrictEqual(new ReauthenticationRequiredError());

	expect(tracker.history.select).toMatchObject([
		{
			sql: oneLine`
				select "token" from "directus_sessions"
				where "token" = $1 and "user" = $2 and "expires" >= $3
				and "last_reauthentication" >= $4 limit $5
			`,
		},
	]);

	expect(tracker.history.delete).toStrictEqual([]);
});

test('an extension deleting the account\'s last identity is refused', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-email', user: 'user-own' },
	]);

	const service = new UserIdentitiesService({ knex: db, schema });

	await expect(service['validateKeysToDelete'](
		['identity-own-email'],
		{},
		db,
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'The identity "identity-own-email" is the account\'s last identity',
	}));

	// Rule 14 A: the delete committing second reads the first one's commit
	expect(tracker.history.select).toMatchObject([
		{
			sql: 'select "id", "user", "primary" from "directus_user_identities"'
				+ ' where "user" in (select "user" from "directus_user_identities"'
				+ ' where "id" in ($1)) for update',
			bindings: ['identity-own-email'],
		},
	]);
});

test(oneLine`
	an extension deleting the account's primary identity is refused
`, async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-email', user: 'user-own', primary: true },
		{ id: 'identity-own-github', user: 'user-own', primary: false },
	]);

	const service = new UserIdentitiesService({ knex: db, schema });

	// 101 A: an account holding identities keeps one flagged primary
	await expect(service['validateKeysToDelete'](
		['identity-own-email'],
		{},
		db,
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'The identity "identity-own-email" is the account\'s primary'
			+ ' identity: flag another one primary first',
	}));
});

test.each([
	{
		rows: [{ id: 'identity-own-email', user: 'user-own', primary: false }],
		reason: 'The identity "identity-own-email" is the account\'s last identity',
	},
	{
		rows: [
			{ id: 'identity-own-email', user: 'user-own', primary: true },
			{ id: 'identity-own-github', user: 'user-own', primary: false },
		],
		reason: 'The identity "identity-own-email" is the account\'s primary'
			+ ' identity: flag another one primary first',
	},
])('an upper-case key is refused like the stored one: $reason', async ({
	rows,
	reason,
}) => {
	tracker.on.select('directus_user_identities').response(rows);

	const service = new UserIdentitiesService({ knex: db, schema });

	// Postgres matches a uuid in any case and returns it lower-case
	await expect(service['validateKeysToDelete'](
		['IDENTITY-OWN-EMAIL'],
		{},
		db,
	)).rejects.toStrictEqual(new InvalidPayloadError({ reason }));
});

test('an identity of an account holding others is deleted', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-email', user: 'user-own' },
		{ id: 'identity-own-github', user: 'user-own' },
	]);

	const service = new UserIdentitiesService({ knex: db, schema });

	await expect(service['validateKeysToDelete'](
		['identity-own-github'],
		{},
		db,
	)).resolves.toBe(undefined);
});

test('a delete reads no identity before its transaction', async () => {
	const superDeleteMany = vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValue(['identity-own-email']);

	await new UserIdentitiesService({ knex: db, schema })
		.deleteMany(['identity-own-email']);

	expect(superDeleteMany).toHaveBeenCalledWith(['identity-own-email'], {});
	expect(tracker.history.select).toStrictEqual([]);
});

test('an address another account holds, case aside, is refused', async () => {
	tracker.on.select('directus_user_identities').response([
		{ user: 'user-own', value: 'own@example.com' },
	]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-other', kind: 'email', value: 'Own@Example.com' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{
			user: 'user-other',
			kind: 'email',
			value: 'Own@Example.com',
			email: 'Own@Example.com',
		}],
		{
			preMutationError: new EmailHeldByAnotherAccountError({
				collection: 'directus_user_identities',
				field: 'value',
				value: 'own@example.com',
			}),
		},
	);

	// 83 A: postgres folds both sides, not JavaScript
	expect(tracker.history.select[0]!.sql).toBe(
		'select "user", "value" from "directus_user_identities"'
		+ ' where "kind" = $1 and LOWER("value") IN (LOWER($2))',
	);

	expect(tracker.history.select[0]!.bindings).toEqual([
		'email',
		'Own@Example.com',
	]);
});

test('an address the same account holds, case aside, is refused', async () => {
	tracker.on.select('directus_user_identities').response([
		{ user: 'user-own', value: 'own@example.com' },
	]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-own', kind: 'email', value: 'Own@Example.com' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{
			user: 'user-own',
			kind: 'email',
			value: 'Own@Example.com',
			email: 'Own@Example.com',
		}],
		{
			preMutationError: new EmailHeldByThisAccountError({
				collection: 'directus_user_identities',
				field: 'value',
				value: 'own@example.com',
			}),
		},
	);
});

test('153 A: a held address is named with whose account holds it', () => {
	const errorDetails = {
		collection: 'directus_user_identities',
		field: 'value',
		value: 'own@example.com',
	};

	expect(new EmailHeldByThisAccountError(errorDetails)).toMatchObject({
		message: 'own@example.com is already an address of this account.',
		code: 'RECORD_NOT_UNIQUE',
		status: 400,
		extensions: errorDetails,
	});

	expect(new EmailHeldByAnotherAccountError(errorDetails)).toMatchObject({
		message: 'own@example.com is already linked to another account.',
		code: 'RECORD_NOT_UNIQUE',
		status: 400,
		extensions: errorDetails,
	});
});

test('one address sent twice is refused', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-own', kind: 'email', value: 'new@example.com' },
		{ user: 'user-other', kind: 'email', value: 'NEW@example.com' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[
			{
				user: 'user-own',
				kind: 'email',
				value: 'new@example.com',
				email: 'new@example.com',
			},
			{
				user: 'user-other',
				kind: 'email',
				value: 'NEW@example.com',
				email: 'NEW@example.com',
			},
		],
		{
			preMutationError: new RecordNotUniqueError({
				collection: 'directus_user_identities',
				field: 'value',
				value: '[new@example.com]',
			}),
		},
	);
});

test('an email identity holding no address is refused', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-own', kind: 'email', value: 'not-an-address' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{
			user: 'user-own',
			kind: 'email',
			value: 'not-an-address',
			email: 'not-an-address',
		}],
		{
			preMutationError: new FailedValidationError({
				field: 'value',
				type: 'email',
				path: [],
			}),
		},
	);

	expect(tracker.history.select).toEqual([]);
});

test('an email identity stores its address as its email (78 D)', async () => {
	tracker.on.select('directus_user_identities').response([]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{
			user: 'user-own',
			kind: 'email',
			value: 'Own@Example.com',
			primary: true,
		},
		{ user: 'user-own', kind: 'github', value: '12345', email: 'own@x.test' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[
			{
				user: 'user-own',
				kind: 'email',
				value: 'Own@Example.com',
				primary: true,
				email: 'Own@Example.com',
			},
			{
				user: 'user-own',
				kind: 'github',
				value: '12345',
				email: 'own@x.test',
			},
		],
		{},
	);
});

test('an SSO identity is created unchecked', async () => {
	tracker.on.select('directus_user_identities').response([
		{ user: 'user-own' },
	]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-own', kind: 'github', value: '12345' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-own', kind: 'github', value: '12345' }],
		{},
	);

	// 102 B: only whether the account holds an identity already
	expect(tracker.history.select).toMatchObject([{
		sql: 'select distinct "user" from "directus_user_identities"'
			+ ' where "user" in ($1)',
		bindings: ['user-own'],
	}]);
});

test('an account\'s first identity is flagged primary (102 B)', async () => {
	tracker.on.select('directus_user_identities').response([]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-new', kind: 'github', value: '12345', primary: false },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-new', kind: 'github', value: '12345', primary: true }],
		{},
	);
});

test(oneLine`
	an empty account given two unflagged identities
	is refused (102 B)
`, async () => {
	tracker.on.select('directus_user_identities').response([]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-new', kind: 'github', value: '12345' },
		{ user: 'user-new', kind: 'gitlab', value: '67890' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[
			{ user: 'user-new', kind: 'github', value: '12345' },
			{ user: 'user-new', kind: 'gitlab', value: '67890' },
		],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'An account with several identities flags one of them'
					+ ' "primary"',
			}),
		},
	);
});

test(oneLine`
	two identities of one account flagged primary
	are refused (102 B)
`, async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-own', kind: 'github', value: '12345', primary: true },
		{ user: 'user-own', kind: 'gitlab', value: '67890', primary: true },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[
			{ user: 'user-own', kind: 'github', value: '12345', primary: true },
			{ user: 'user-own', kind: 'gitlab', value: '67890', primary: true },
		],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'An account flags only one of its identities "primary"',
			}),
		},
	);

	expect(tracker.history.select).toStrictEqual([]);
});

test(oneLine`
	a new identity flagged primary on an account holding a primary one
	is refused (114 B)
`, async () => {
	tracker.on.select('directus_user_identities').response([
		{ user: 'user-own' },
	]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-own', kind: 'github', value: '12345', primary: true },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-own', kind: 'github', value: '12345', primary: true }],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'An account flags only one of its identities "primary"',
			}),
		},
	);

	expect(tracker.history.select).toMatchObject([{
		sql: 'select distinct "user" from "directus_user_identities"'
			+ ' where "user" in ($1) and "primary" = $2',
		bindings: ['user-own', true],
	}]);
});

test(oneLine`
	a new identity flagged primary on an account holding no primary one
	goes through (114 B)
`, async () => {
	tracker.on.select('directus_user_identities').response([]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-new', kind: 'github', value: '12345', primary: true },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-new', kind: 'github', value: '12345', primary: true }],
		{},
	);

	expect(tracker.history.select).toMatchObject([{
		sql: 'select distinct "user" from "directus_user_identities"'
			+ ' where "user" in ($1) and "primary" = $2',
		bindings: ['user-new', true],
	}]);
});

test(oneLine`
	an identity of an account the same create inserted reads no identity
	(121 A)
`, async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany(
		[{ user: 'USER-NEW', kind: 'github', value: '12345', primary: true }],
		{ createdParentKeys: ['user-new'] },
	);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'USER-NEW', kind: 'github', value: '12345', primary: true }],
		{ createdParentKeys: ['user-new'] },
	);

	expect(tracker.history.select).toStrictEqual([]);
});

test(oneLine`
	the one unflagged identity of an account the same create inserted
	is flagged primary unread (121 A)
`, async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany(
		[{ user: 'user-new', kind: 'github', value: '12345' }],
		{ createdParentKeys: ['user-new'] },
	);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-new', kind: 'github', value: '12345', primary: true }],
		{ createdParentKeys: ['user-new'] },
	);

	expect(tracker.history.select).toStrictEqual([]);
});

test(oneLine`
	two unflagged identities of an account the same create inserted
	are refused unread (121 A)
`, async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({ knex: db, schema }).createMany(
		[
			{ user: 'user-new', kind: 'github', value: '12345' },
			{ user: 'user-new', kind: 'gitlab', value: '67890' },
		],
		{ createdParentKeys: ['user-new'] },
	);

	expect(superCreateMany).toHaveBeenCalledWith(
		[
			{ user: 'user-new', kind: 'github', value: '12345' },
			{ user: 'user-new', kind: 'gitlab', value: '67890' },
		],
		{
			createdParentKeys: ['user-new'],
			preMutationError: new InvalidPayloadError({
				reason: 'An account with several identities flags one of them'
					+ ' "primary"',
			}),
		},
	);

	expect(tracker.history.select).toStrictEqual([]);
});

test(oneLine`
	an identity flagged primary on a stored account holding a primary one
	is still refused next to a created account (121 A)
`, async () => {
	tracker.on.select('directus_user_identities').response([
		{ user: 'user-own' },
	]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({ knex: db, schema }).createMany(
		[
			{ user: 'user-new', kind: 'github', value: '12345', primary: true },
			{ user: 'user-own', kind: 'gitlab', value: '67890', primary: true },
		],
		{ createdParentKeys: ['user-new'] },
	);

	expect(superCreateMany).toHaveBeenCalledWith(
		[
			{ user: 'user-new', kind: 'github', value: '12345', primary: true },
			{ user: 'user-own', kind: 'gitlab', value: '67890', primary: true },
		],
		{
			createdParentKeys: ['user-new'],
			preMutationError: new InvalidPayloadError({
				reason: 'An account flags only one of its identities "primary"',
			}),
		},
	);

	expect(tracker.history.select).toMatchObject([{
		sql: 'select distinct "user" from "directus_user_identities"'
			+ ' where "user" in ($1) and "primary" = $2',
		bindings: ['user-own', true],
	}]);
});

test('a non-admin create outside a users write is refused (79 B)', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-eve', role: 'staff', admin: false } as any,
	}).createMany([
		{ user: 'user-admin', kind: 'github', value: 'eve-oauth' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-admin', kind: 'github', value: 'eve-oauth' }],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'Only the register, login and invite flows write an'
					+ ' identity',
			}),
		},
	);
});

test(oneLine`
	a non-admin create nested in another collection's write is refused (79 B)
`, async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-eve', role: 'staff', admin: false } as any,
		nested: ['identity'],
	}).createMany([
		{ user: 'user-admin', kind: 'github', value: 'eve-oauth' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-admin', kind: 'github', value: 'eve-oauth' }],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'Only the register, login and invite flows write an'
					+ ' identity',
			}),
		},
	);
});

test('an admin create outside a users write goes through (79 B)', async () => {
	tracker.on.select('directus_user_identities').response([
		{ user: 'user-ada' },
	]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
	}).createMany([
		{ user: 'user-ada', kind: 'github', value: 'ada-oauth' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-ada', kind: 'github', value: 'ada-oauth' }],
		{},
	);
});

test('a "primary" other than a boolean is refused', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-own', kind: 'github', value: '12345', primary: 'false' as any },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-own', kind: 'github', value: '12345', primary: 'false' }],
		{
			preMutationError: new InvalidPayloadError({
				reason: '"primary" must be a boolean',
			}),
		},
	);
});

test('a user\'s write of an identity\'s value is refused', async () => {
	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-own-email']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-own', role: null } as any,
	}).updateGroups([
		{ keys: ['identity-own-email'], data: { value: 'new@example.com' } },
	]);

	expect(superUpdateGroups).toHaveBeenCalledWith(
		[{ keys: ['identity-own-email'], data: { value: 'new@example.com' } }],
		{
			preMutationErrorsByKey: new Map([[
				'identity-own-email',
				new InvalidPayloadError({
					reason: 'You can\'t change the "value" value manually',
				}),
			]]),
		},
	);
});

test('a user\'s write of an identity\'s "primary" goes through', async () => {
	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-own-email']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-own', role: null } as any,
	}).updateGroups([
		{ keys: ['identity-own-email'], data: { primary: true } },
	]);

	expect(superUpdateGroups).toHaveBeenCalledWith(
		[{ keys: ['identity-own-email'], data: { primary: true } }],
		{},
	);
});

test('the api\'s own write of an identity\'s SSO fields goes through', async () => {
	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-own-github']);

	await new UserIdentitiesService({ knex: db, schema }).updateGroups([
		{ keys: ['identity-own-github'], data: { auth_data: '{}' } },
	]);

	expect(superUpdateGroups).toHaveBeenCalledWith(
		[{ keys: ['identity-own-github'], data: { auth_data: '{}' } }],
		{},
	);
});

test('readFirstIdentity takes the flagged row, then the oldest', async () => {
	tracker.on.select('directus_user_identities').response({
		id: 'identity-own-github',
		kind: 'github',
	});

	expect(await new UserIdentitiesService({ knex: db, schema })
		.readFirstIdentity('user-own')).toEqual({
		id: 'identity-own-github',
		kind: 'github',
	});

	expect(tracker.history.select[0]!.sql).toBe(
		'select * from "directus_user_identities" where "user" = $1'
		+ ' order by "primary" desc, "date_created" asc, "id" asc limit $2',
	);

	expect(tracker.history.select[0]!.bindings).toEqual(['user-own', 1]);
});

test('readPasswordLoginIdentity is undefined for an unheld address', async () => {
	tracker.on.select('directus_user_identities').response([]);

	expect(await new UserIdentitiesService({ knex: db, schema })
		.readPasswordLoginIdentity('Nobody@Example.com')).toBe(undefined);
});

test('readPasswordLoginIdentity reads the account in one statement', async () => {
	tracker.on.select('directus_user_identities').response([]);

	await new UserIdentitiesService({ knex: db, schema })
		.readPasswordLoginIdentity('Own@Example.com');

	expect(tracker.history.select[0]!.sql).toBe(
		'select * from "directus_user_identities" where "user" in'
		+ ' (select "user" from "directus_user_identities"'
		+ ' where "kind" = $1 and LOWER("value") = LOWER($2))'
		+ ' order by "primary" desc, "date_created" asc, "id" asc',
	);

	// 83 A: postgres folds both sides, not JavaScript
	expect(tracker.history.select[0]!.bindings).toEqual([
		'email',
		'Own@Example.com',
	]);
});

test('readPasswordLoginIdentity takes a verified later address', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-github', kind: 'github', value: '12345' },
		{
			id: 'identity-own-email',
			kind: 'email',
			value: 'own@example.com',
			verified: true,
		},
	]);

	expect(await new UserIdentitiesService({ knex: db, schema })
		.readPasswordLoginIdentity('Own@Example.com')).toEqual({
		id: 'identity-own-email',
		kind: 'email',
		value: 'own@example.com',
		verified: true,
	});
});

test('readPasswordLoginIdentity takes the unverified first identity', async () => {
	tracker.on.select('directus_user_identities').response([
		{
			id: 'identity-own-email',
			kind: 'email',
			value: 'own@example.com',
			verified: false,
		},
		{ id: 'identity-own-github', kind: 'github', value: '12345' },
	]);

	expect(await new UserIdentitiesService({ knex: db, schema })
		.readPasswordLoginIdentity('own@example.com')).toEqual({
		id: 'identity-own-email',
		kind: 'email',
		value: 'own@example.com',
		verified: false,
	});
});

test('readPasswordLoginIdentity refuses an unverified later address', async () => {
	tracker.on.select('directus_user_identities').response([
		{
			id: 'identity-own-email',
			kind: 'email',
			value: 'own@example.com',
			verified: true,
		},
		{
			id: 'identity-own-email-new',
			kind: 'email',
			value: 'own.new@example.com',
			verified: false,
		},
	]);

	expect(await new UserIdentitiesService({ knex: db, schema })
		.readPasswordLoginIdentity('own.new@example.com')).toBe(undefined);
});

test('readPasswordAddress is null for an account without an email', async () => {
	tracker.on.select('directus_user_identities').response([
		{ email: null },
	]);

	expect(await new UserIdentitiesService({ knex: db, schema })
		.readPasswordAddress('user-own')).toBe(null);
});

test('readPasswordAddress returns the email shown first', async () => {
	tracker.on.select('directus_user_identities').response([
		{ email: 'own@example.com' },
		{ email: 'own.old@example.com' },
	]);

	expect(await new UserIdentitiesService({ knex: db, schema })
		.readPasswordAddress('user-own')).toBe('own@example.com');
});

test('readPasswordAddress takes an SSO row email (point 8 A)', async () => {
	tracker.on.select('directus_user_identities').response([
		{ email: 'own@example.com' },
		{ email: 'own.old@example.com' },
	]);

	expect(await new UserIdentitiesService({ knex: db, schema })
		.readPasswordAddress('user-own')).toBe('own@example.com');
});

test('readPasswordAddress skips an SSO row with no email (point 8 A)', async () => {
	tracker.on.select('directus_user_identities').response([
		{ email: null },
		{ email: 'own@example.com' },
	]);

	expect(await new UserIdentitiesService({ knex: db, schema })
		.readPasswordAddress('user-own')).toBe('own@example.com');
});

test('readPasswordAddress orders the flagged row, then the oldest', async () => {
	tracker.on.select('directus_user_identities').response([]);

	await new UserIdentitiesService({ knex: db, schema })
		.readPasswordAddress('user-own');

	expect(tracker.history.select[0]!.sql).toBe(
		'select "email" from "directus_user_identities"'
		+ ' where "user" = $1'
		+ ' order by "primary" desc, "date_created" asc, "id" asc',
	);

	expect(tracker.history.select[0]!.bindings).toEqual(['user-own']);
});

test('an identity created through /items flushes the response cache', async () => {
	tracker.on.select('directus_user_identities').response([
		{ user: 'user-own' },
	]);

	vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	const service = new UserIdentitiesService({ knex: db, schema });

	await service.createMany([
		{ user: 'user-own', kind: 'github', value: '12345' },
	]);

	// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
	expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls).toStrictEqual([
		[db, service.cache, {}],
	]);
});

test('an identity flagged primary through /items flushes the cache', async () => {
	vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-own-email']);

	const service = new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-own', role: null } as any,
	});

	await service.updateGroups([
		{ keys: ['identity-own-email'], data: { primary: true } },
	]);

	expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls).toStrictEqual([
		[db, service.cache, {}],
	]);
});

test('an identity deleted through /items flushes the response cache', async () => {
	tracker.on.select('select distinct "user"').response([{ user: 'user-own' }]);

	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-github', user: 'user-own' },
	]);

	vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValue(['identity-own-github']);

	const service = new UserIdentitiesService({ knex: db, schema });

	await service.deleteMany(['identity-own-github']);

	expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls).toStrictEqual([
		[db, service.cache, {}],
	]);
});

test('a verified address flushes the cache (94 A verified_email)', async () => {
	vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-own-email']);

	const service = new UserIdentitiesService({
		knex: db,
		schema,
		accountability: null,
	});

	await service.updateGroups([
		{ keys: ['identity-own-email'], data: { verified: true } },
	]);

	// A cached `$CURRENT_USER.identities.verified_email` still holds null
	expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls).toStrictEqual([
		[db, service.cache, {}],
	]);
});

test('an SSO login writing the stored address again flushes nothing', async () => {
	vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-own-github']);

	await new UserIdentitiesService({ knex: db, schema, accountability: null })
		.updateGroups([
			{
				keys: ['identity-own-github'],
				data: {
					email: 'ada@example.com',
					user_info: { sub: 'ada-sub' },
					scope: 'read:user',
					auth_data: '{"refreshToken":"next"}',
				},
			},
		]);

	// Rule 15 B: sso-identity flushes itself when the address changed
	expect(flushResponseCacheAfterCommit).not.toHaveBeenCalled();
});

test('a rotated refresh token flushes nothing', async () => {
	vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-own-github']);

	await new UserIdentitiesService({ knex: db, schema, accountability: null })
		.updateGroups([
			{
				keys: ['identity-own-github'],
				data: { auth_data: '{"refreshToken":"rotated"}' },
			},
		]);

	expect(flushResponseCacheAfterCommit).not.toHaveBeenCalled();
});

test('an identity flagged primary unflags the account\'s other ones', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-email', primary: true, verified: true },
		{ id: 'identity-own-github', primary: false, verified: true },
	]);

	const updateMany = vi.spyOn(UserIdentitiesService.prototype, 'updateMany')
		.mockResolvedValue(['identity-own-email']);

	await new UserIdentitiesService({ knex: db, schema })['validateGroupsToUpdate'](
		[{ keys: ['identity-own-github'], data: { primary: true } }],
		db,
	);

	// Rule 17 A: an extension or a flow flagging one gets it too, and a flow on
	// the identities' update sees each unflagged row
	expect(updateMany).toHaveBeenCalledWith(
		['identity-own-email'],
		{ primary: false },
	);
});

test(oneLine`
	two identities of one account flagged primary at
	once are refused (102 B)
`, async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-email', user: 'user-own', primary: true, verified: true },
		{ id: 'identity-own-github', user: 'user-own', primary: false, verified: true },
		{ id: 'identity-own-gitlab', user: 'user-own', primary: false, verified: true },
	]);

	const updateMany = vi.spyOn(UserIdentitiesService.prototype, 'updateMany')
		.mockResolvedValue(['identity-own-email']);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateGroupsToUpdate'
	](
		[{
			keys: ['identity-own-github', 'identity-own-gitlab'],
			data: { primary: true },
		}],
		db,
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'An account flags only one of its identities "primary"',
	}));

	expect(updateMany).not.toHaveBeenCalled();
});

test(oneLine`
	an admin unflagging the account's primary identity
	is refused (102 B)
`, async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-email', user: 'user-own', primary: true, verified: true },
		{ id: 'identity-own-github', user: 'user-own', primary: false, verified: true },
	]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
	})['validateGroupsToUpdate'](
		[{ keys: ['identity-own-email'], data: { primary: false } }],
		db,
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'The identity "identity-own-email" is the account\'s primary'
			+ ' identity: flag another one primary instead',
	}));
});

test('an unverified identity flagged primary is refused (82 A\')', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own', primary: true, verified: false },
		{ id: 'identity-added', primary: false, verified: false },
	]);

	const updateMany = vi.spyOn(UserIdentitiesService.prototype, 'updateMany')
		.mockResolvedValue(['identity-own']);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateGroupsToUpdate'
	](
		[{ keys: ['identity-added'], data: { primary: true } }],
		db,
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'The identity "identity-added" is not verified',
	}));

	expect(updateMany).not.toHaveBeenCalled();
});

test(oneLine`
	the oldest identity of an account holding a verified one is refused
	primary while unverified (82 A')
`, async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own', primary: false, verified: false },
		{ id: 'identity-github', primary: true, verified: true },
	]);

	vi.spyOn(UserIdentitiesService.prototype, 'updateMany')
		.mockResolvedValue(['identity-github']);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateGroupsToUpdate'
	](
		[{ keys: ['identity-own'], data: { primary: true } }],
		db,
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'The identity "identity-own" is not verified',
	}));
});

test(oneLine`
	the oldest identity of an account holding no verified one is flagged
	primary (82 A')
`, async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own', primary: false, verified: false },
		{ id: 'identity-added', primary: true, verified: false },
	]);

	const updateMany = vi.spyOn(UserIdentitiesService.prototype, 'updateMany')
		.mockResolvedValue(['identity-added']);

	await new UserIdentitiesService({ knex: db, schema })['validateGroupsToUpdate'](
		[{ keys: ['identity-own'], data: { primary: true } }],
		db,
	);

	expect(updateMany).toHaveBeenCalledWith(
		['identity-added'],
		{ primary: false },
	);

	expect(tracker.history.select[0]!.sql).toBe(
		'select "id", "user", "primary", "verified" from "directus_user_identities"'
		+ ' where "user" in (select "user" from "directus_user_identities"'
		+ ' where "id" in ($1)) order by "date_created" asc, "id" asc',
	);
});

test('a verified identity records when and by whom (91 A\')', async () => {
	tracker.on.select('directus_user_identities').response([
		{ user: 'user-ada' },
	]);

	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-12-03T10:00:00.000Z'));

	onTestFinished(() => {
		vi.useRealTimers();
	});

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
	}).createMany([
		{ user: 'user-ada', kind: 'github', value: 'ada-oauth', verified: true },
		{
			user: 'user-ada',
			kind: 'gitlab',
			value: 'ada-lab',
			verified: true,
			date_verified: '2026-11-02T09:00:00.000Z',
			user_verified: null,
		},
		{ user: 'user-ada', kind: 'google', value: 'ada-google' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[
			{
				user: 'user-ada',
				kind: 'github',
				value: 'ada-oauth',
				verified: true,
				date_verified: new Date('2026-12-03T10:00:00.000Z'),
				user_verified: 'user-admin',
			},
			{
				user: 'user-ada',
				kind: 'gitlab',
				value: 'ada-lab',
				verified: true,
				date_verified: '2026-11-02T09:00:00.000Z',
				user_verified: null,
			},
			{ user: 'user-ada', kind: 'google', value: 'ada-google' },
		],
		{},
	);
});

test('an unverified create with a verification date is refused (92 C)', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
	}).createMany([
		{
			user: 'user-ann',
			kind: 'github',
			value: 'ann-oauth',
			verified: false,
			date_verified: '2026-11-02T09:00:00.000Z',
		},
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{
			user: 'user-ann',
			kind: 'github',
			value: 'ann-oauth',
			verified: false,
			date_verified: '2026-11-02T09:00:00.000Z',
		}],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'An unverified identity holds no "date_verified"',
			}),
		},
	);
});

test('a create with no verified and a verifier is refused (92 C)', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', role: 'admin', admin: true } as any,
	}).createMany([
		{
			user: 'user-ann',
			kind: 'github',
			value: 'ann-oauth',
			user_verified: 'user-admin',
		},
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{
			user: 'user-ann',
			kind: 'github',
			value: 'ann-oauth',
			user_verified: 'user-admin',
		}],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'An unverified identity holds no "user_verified"',
			}),
		},
	);
});

test(oneLine`
	a system update unverifying with a date is refused (92 C): only the system
	patches "verified"
`, async () => {
	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-ann']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: null,
	}).updateGroups([
		{
			keys: ['identity-ann'],
			data: { verified: false, date_verified: '2026-11-02T09:00:00.000Z' },
		},
	]);

	expect(superUpdateGroups).toHaveBeenCalledWith(
		[{
			keys: ['identity-ann'],
			data: { verified: false, date_verified: null, user_verified: null },
		}],
		{
			preMutationErrorsByKey: new Map([[
				'identity-ann',
				new InvalidPayloadError({
					reason: 'An unverified identity holds no "date_verified"',
				}),
			]]),
		},
	);
});

test(oneLine`
	an identity the system verifies records when, by no user (91 A')
`, async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-12-03T10:00:00.000Z'));

	onTestFinished(() => {
		vi.useRealTimers();
	});

	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-own', 'identity-old']);

	await new UserIdentitiesService({ knex: db, schema, accountability: null })
		.updateGroups([
			{ keys: ['identity-own'], data: { verified: true } },
			{ keys: ['identity-old'], data: { verified: false } },
		]);

	expect(superUpdateGroups).toHaveBeenCalledWith(
		[
			{
				keys: ['identity-own'],
				data: {
					verified: true,
					date_verified: new Date('2026-12-03T10:00:00.000Z'),
					user_verified: null,
				},
			},
			{
				keys: ['identity-old'],
				data: { verified: false, date_verified: null, user_verified: null },
			},
		],
		{},
	);
});
