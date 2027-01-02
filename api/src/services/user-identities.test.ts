import {
	ForbiddenError,
	InvalidPayloadError,
	ReauthenticationRequiredError,
} from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import type { MutationOptions } from '@directus/types';
import { oneLine } from '@directus/utils';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, expect, test, vi } from 'vitest';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import {
	fireNestedActionEvents,
} from '../utils/clear-caches-then-fire-actions.js';
import { flagProvedAddressContact } from './proven-addresses.js';
import { ItemsService } from './items.js';
import { UserIdentitiesService } from './user-identities.js';

vi.mock('./proven-addresses.js', () => {
	return {
		flagProvedAddressContact: vi.fn(),
	};
});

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

const { mockEnv } = vi.hoisted((): { mockEnv: Record<string, unknown> } => {
	return {
		mockEnv: {
			EMAIL_TEMPLATES_PATH: './templates',
			REAUTHENTICATION_TTL: '5m',
		},
	};
});

vi.mock('@directus/env', () => {
	return {
		useEnv: vi.fn().mockReturnValue(mockEnv),
	};
});

const schema = new SchemaBuilder()
	.collection('directus_user_identities', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('kind').string();
		c.field('value').string();
		c.field('email').uuid();
		c.field('date_created').timestamp();
		c.field('scope').text();
	})
	.build();

const db = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
	delete mockEnv['USER_IDENTITY_DELETE_ALLOWED'];
	vi.restoreAllMocks();
	vi.mocked(flushResponseCacheAfterCommit).mockClear();
	vi.mocked(flagProvedAddressContact).mockReset();
	vi.mocked(fireNestedActionEvents).mockReset();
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
				select "proof"."last_reauthentication"
				from "directus_sessions" as "session"
				inner join "directus_sessions" as "proof"
				on "proof"."login_id" = "session"."login_id"
				where "session"."token" = $1 and "session"."user" = $2
				and "session"."expires" >= $3
				and "proof"."last_reauthentication" >= $4
				order by "proof"."last_reauthentication" desc limit $5
			`,
		},
	]);

	expect(tracker.history.delete).toStrictEqual([]);
});

test('an account\'s last way to log in is refused its delete', async () => {
	tracker.on.select('"directus_user_emails"').response([]);

	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google' },
	]);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateKeysToDelete'
	](['identity-google'], {}, db)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'The identity "identity-google" is the account\'s last way to log'
			+ ' in: add an address first',
	}));

	// Rule 14 A: the delete committing second reads the first one's commit. The
	// addresses are locked first, as a delete of an address does.
	expect(tracker.history.select).toMatchObject([
		{
			sql: 'select "id", "user" from "directus_user_emails" where "user" in'
				+ ' (select "user" from "directus_user_identities"'
				+ ' where "id" in ($1)) for update',
			bindings: ['identity-google'],
		},
		{
			sql: 'select "id", "user", "kind", "email"'
				+ ' from "directus_user_identities" where "user" in'
				+ ' (select "user" from "directus_user_identities"'
				+ ' where "id" in ($1)) for update',
			bindings: ['identity-google'],
		},
	]);

	expect(flagProvedAddressContact).not.toHaveBeenCalled();
});

test('a delete of both identities of an account is refused', async () => {
	tracker.on.select('"directus_user_emails"').response([]);

	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google' },
		{ id: 'identity-github', user: 'user-ada', kind: 'github' },
	]);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateKeysToDelete'
	](['identity-google', 'identity-github'], {}, db))
		.rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The identity "identity-google" is the account\'s last way to'
				+ ' log in: add an address first',
		}));
});

test('the account holding no address is the one named', async () => {
	tracker.on.select('"directus_user_emails"').response([{ user: 'user-ada' }]);

	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-ada', user: 'user-ada', kind: 'google' },
		{ id: 'identity-bob', user: 'user-bob', kind: 'github' },
	]);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateKeysToDelete'
	](['identity-ada', 'identity-bob'], {}, db))
		.rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The identity "identity-bob" is the account\'s last way to log'
				+ ' in: add an address first',
		}));
});

test('the last identity of an account holding an address goes', async () => {
	tracker.on.select('"directus_user_emails"').response([{ user: 'user-ada' }]);

	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google', email: null },
	]);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateKeysToDelete'
	](['identity-google'], {}, db)).resolves.toBe(undefined);
});

test('an identity of an account holding others goes', async () => {
	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google', email: null },
		{ id: 'identity-github', user: 'user-ada', kind: 'github', email: null },
	]);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateKeysToDelete'
	](['identity-google'], {}, db)).resolves.toBe(undefined);
});

test('an upper-case key names the same last identity', async () => {
	tracker.on.select('"directus_user_emails"').response([]);

	tracker.on.select('"directus_user_identities"').response([
		{
			id: '6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c',
			user: 'user-ada',
			kind: 'google',
		},
	]);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateKeysToDelete'
	](['6A0E2B1C-3D4F-4E5A-8B9C-0D1E2F3A4B5C'], {}, db))
		.rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The identity "6a0e2b1c-3d4f-4e5a-8b9c-0d1e2f3a4b5c" is the'
				+ ' account\'s last way to log in: add an address first',
		}));
});

test(oneLine`
	an owner's delete of a login proving an address checks its contact
	(238.1 A)
`, async () => {
	tracker.on.select('directus_sessions')
		.response({ last_reauthentication: new Date() });

	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google', email: 'a-1' },
		{ id: 'identity-github', user: 'user-ada', kind: 'github', email: null },
	]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-ada', session: 'session-ada' } as any,
	})['validateKeysToDelete'](['identity-google'], {}, db))
		.resolves.toBe(undefined);

	expect(vi.mocked(flagProvedAddressContact).mock.calls).toStrictEqual([[
		{ knex: db, schema, bypassEmitAction: undefined },
		{
			identityIds: ['identity-google'],
			addressId: 'a-1',
			kind: 'google',
			isRemovedByOwner: true,
		},
	]]);
});

test(oneLine`
	an admin's delete of two logins proving one address checks it once
	(238.1 A)
`, async () => {
	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google', email: 'a-1' },
		{ id: 'identity-github', user: 'user-ada', kind: 'github', email: 'a-1' },
		{ id: 'identity-gitlab', user: 'user-ada', kind: 'gitlab', email: null },
	]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-bob', admin: true } as any,
	})['validateKeysToDelete'](['identity-google', 'identity-github'], {}, db))
		.resolves.toBe(undefined);

	expect(vi.mocked(flagProvedAddressContact).mock.calls).toStrictEqual([[
		{ knex: db, schema, bypassEmitAction: undefined },
		{
			identityIds: ['identity-google', 'identity-github'],
			addressId: 'a-1',
			kind: 'google',
			isRemovedByOwner: false,
		},
	]]);
});

test(oneLine`
	a delete of a mail-link identity and the login proving one address names
	the login, whichever row is read first (238.1 A)
`, async () => {
	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-mail', user: 'user-ada', kind: 'mail-link', email: 'a-1' },
		{ id: 'identity-google', user: 'user-ada', kind: 'google', email: 'a-1' },
		{ id: 'identity-gitlab', user: 'user-ada', kind: 'gitlab', email: null },
	]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-bob', admin: true } as any,
	})['validateKeysToDelete'](['identity-mail', 'identity-google'], {}, db))
		.resolves.toBe(undefined);

	expect(vi.mocked(flagProvedAddressContact).mock.calls).toStrictEqual([[
		{ knex: db, schema, bypassEmitAction: undefined },
		{
			identityIds: ['identity-mail', 'identity-google'],
			addressId: 'a-1',
			kind: 'google',
			isRemovedByOwner: false,
		},
	]]);
});

test(oneLine`
	a delete of logins proving two addresses counts none of them as a kept
	proof (238.1 A)
`, async () => {
	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google', email: 'a-1' },
		{ id: 'identity-github', user: 'user-ada', kind: 'github', email: 'a-2' },
		{ id: 'identity-gitlab', user: 'user-ada', kind: 'gitlab', email: null },
	]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-bob', admin: true } as any,
	})['validateKeysToDelete'](['identity-google', 'identity-github'], {}, db))
		.resolves.toBe(undefined);

	expect(vi.mocked(flagProvedAddressContact).mock.calls).toStrictEqual([
		[
			{ knex: db, schema, bypassEmitAction: undefined },
			{
				identityIds: ['identity-google', 'identity-github'],
				addressId: 'a-1',
				kind: 'google',
				isRemovedByOwner: false,
			},
		],
		[
			{ knex: db, schema, bypassEmitAction: undefined },
			{
				identityIds: ['identity-google', 'identity-github'],
				addressId: 'a-2',
				kind: 'github',
				isRemovedByOwner: false,
			},
		],
	]);
});

test(oneLine`
	a user's delete of a mail-link identity goes through, checking the contact
	it proved (45 A)
`, async () => {
	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-mail', user: 'user-ada', kind: 'mail-link', email: 'a-1' },
		{ id: 'identity-google', user: 'user-ada', kind: 'google', email: null },
	]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-bob', admin: false } as any,
	})['validateKeysToDelete'](['identity-mail'], {}, db))
		.resolves.toBe(undefined);

	expect(tracker.history.select).toMatchObject([
		{
			sql: 'select "id", "user" from "directus_user_emails" where "user" in'
				+ ' (select "user" from "directus_user_identities"'
				+ ' where "id" in ($1)) for update',
			bindings: ['identity-mail'],
		},
		{
			sql: 'select "id", "user", "kind", "email"'
				+ ' from "directus_user_identities" where "user" in'
				+ ' (select "user" from "directus_user_identities"'
				+ ' where "id" in ($1)) for update',
			bindings: ['identity-mail'],
		},
	]);

	expect(vi.mocked(flagProvedAddressContact).mock.calls).toStrictEqual([[
		{ knex: db, schema, bypassEmitAction: undefined },
		{
			identityIds: ['identity-mail'],
			addressId: 'a-1',
			kind: 'mail-link',
			isRemovedByOwner: false,
		},
	]]);
});

test(oneLine`
	a user's delete of an identity is refused, reading none, under
	USER_IDENTITY_DELETE_ALLOWED false (46 B)
`, async () => {
	mockEnv['USER_IDENTITY_DELETE_ALLOWED'] = false;

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-ada', admin: false } as any,
	})['validateKeysToDelete'](['identity-google'], {}, db))
		.rejects.toStrictEqual(new ForbiddenError({
			reason: 'Only an administrator deletes an identity:'
				+ ' USER_IDENTITY_DELETE_ALLOWED is false',
		}));

	expect(tracker.history.select).toStrictEqual([]);
});

test.each([
	{ deletedBy: 'an admin', accountability: { user: 'user-bob', admin: true } },
	// The delete of an address takes its identities so
	{ deletedBy: 'the api itself', accountability: null },
])(oneLine`
	$deletedBy deletes an identity under USER_IDENTITY_DELETE_ALLOWED false
	(46 B)
`, async ({ accountability }) => {
	mockEnv['USER_IDENTITY_DELETE_ALLOWED'] = false;

	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google', email: 'a-1' },
		{ id: 'identity-discord', user: 'user-ada', kind: 'discord', email: null },
	]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: accountability as any,
	})['validateKeysToDelete'](['identity-google'], {}, db))
		.resolves.toBe(undefined);
});

test(oneLine`
	an admin's delete of a mail-link identity goes through, checking the
	contact it proved (233 A)
`, async () => {
	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-mail', user: 'user-ada', kind: 'mail-link', email: 'a-1' },
		{ id: 'identity-google', user: 'user-ada', kind: 'google', email: null },
	]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-bob', admin: true } as any,
	})['validateKeysToDelete'](['identity-mail'], {}, db))
		.resolves.toBe(undefined);

	expect(vi.mocked(flagProvedAddressContact).mock.calls).toStrictEqual([[
		{ knex: db, schema, bypassEmitAction: undefined },
		{
			identityIds: ['identity-mail'],
			addressId: 'a-1',
			kind: 'mail-link',
			isRemovedByOwner: false,
		},
	]]);
});

test('a mail-link identity is no way to log in (6 A)', async () => {
	tracker.on.select('"directus_user_emails"').response([]);

	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google' },
		{ id: 'identity-mail', user: 'user-ada', kind: 'mail-link' },
	]);

	await expect(new UserIdentitiesService({ knex: db, schema })[
		'validateKeysToDelete'
	](['identity-google'], {}, db)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'The identity "identity-google" is the account\'s last way to log'
			+ ' in: add an address first',
	}));
});

test(oneLine`
	a user's remove of an own identity is refused, reading none, under
	USER_IDENTITY_DELETE_ALLOWED false (46 B)
`, async () => {
	mockEnv['USER_IDENTITY_DELETE_ALLOWED'] = false;

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-ada', admin: false } as any,
	}).removeAccountIdentity(
		'user-ada',
		'8e2b6d14-9c73-4a05-b1f8-2f6a0c9d3e57',
	))
		.rejects.toStrictEqual(new ForbiddenError({
			reason: 'Only an administrator deletes an identity:'
				+ ' USER_IDENTITY_DELETE_ALLOWED is false',
		}));

	expect(tracker.history.all).toStrictEqual([]);
});

test('a delete reads no identity before its transaction', async () => {
	const superDeleteMany = vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValue(['identity-google']);

	await expect(new UserIdentitiesService({ knex: db, schema })
		.deleteMany(['identity-google'])).resolves.toStrictEqual(['identity-google']);

	expect(superDeleteMany.mock.calls).toStrictEqual([[['identity-google'], {}]]);
	expect(tracker.history.select).toStrictEqual([]);
});

test('an SSO identity is created unchecked by the api itself', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-google']);

	await expect(new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-ada', kind: 'google', value: 'g-1', email: 'email-ada' },
	] as any)).resolves.toStrictEqual(['identity-google']);

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[{ user: 'user-ada', kind: 'google', value: 'g-1', email: 'email-ada' }],
		{},
	]]);

	expect(tracker.history.select).toStrictEqual([]);
});

test('a non-admin create outside a login is refused (79 B)', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-ada', admin: false } as any,
	}).createMany([{ user: 'user-ada', kind: 'google', value: 'g-1' }] as any);

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[{ user: 'user-ada', kind: 'google', value: 'g-1' }],
		{
			preMutationError: new InvalidPayloadError({
				reason: 'Only the register, login and invite flows write an identity',
			}),
		},
	]]);
});

test('a non-admin create keeps the error its parent found', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-ada', admin: false } as any,
	}).createMany([{ kind: 'google', value: 'g-1' }] as any, {
		preMutationError: new InvalidPayloadError({
			reason: 'Parent refused',
		}) as any,
	});

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[{ kind: 'google', value: 'g-1' }],
		{ preMutationError: new InvalidPayloadError({ reason: 'Parent refused' }) },
	]]);
});

test(oneLine`
	an admin's create on its own account from a session that proved nothing
	lately is refused (189 A)
`, async () => {
	tracker.on.select('directus_sessions').response(undefined);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: {
			user: 'user-admin',
			admin: true,
			session: 'session-admin',
		} as any,
	}).createMany([{ user: 'user-admin', kind: 'google', value: 'g-1' }] as any);

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[{ user: 'user-admin', kind: 'google', value: 'g-1' }],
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

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: {
			user: 'user-admin',
			admin: true,
			session: 'session-admin',
		} as any,
	}).createMany([
		{ user: { id: 'user-admin' }, kind: 'google', value: 'g-1' },
	] as any);

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[{ user: { id: 'user-admin' }, kind: 'google', value: 'g-1' }],
		{ preMutationError: new ReauthenticationRequiredError() },
	]]);
});

test(oneLine`
	a delete of an own identity from a session that proved nothing lately is
	refused (189 A)
`, async () => {
	tracker.on.select('"directus_user_identities"').response([
		{ id: 'identity-google', user: 'user-ada', kind: 'google' },
		{ id: 'identity-github', user: 'user-ada', kind: 'github' },
	]);

	tracker.on.select('directus_sessions').response(undefined);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-ada', session: 'session-ada' } as any,
	})['validateKeysToDelete'](['identity-google'], {}, db))
		.rejects.toStrictEqual(new ReauthenticationRequiredError());
});

test('an admin create outside a login goes through (79 B)', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-google']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).createMany([{ user: 'user-ada', kind: 'google', value: 'g-1' }] as any);

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[{ user: 'user-ada', kind: 'google', value: 'g-1' }],
		{},
	]]);
});

test(oneLine`
	an admin's mail-link identity takes the id of its address as value and the
	admin as who verified it, unless it sends its own (246 A)
`, async () => {
	tracker.on.select('"directus_user_emails"').response([
		{ id: '7a0d2c34-5b1e-4f6a-9c8d-000000000001', user: 'user-ada' },
		{ id: '7a0d2c34-5b1e-4f6a-9c8d-000000000002', user: 'user-ada' },
	]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['proof-one', 'proof-two', 'identity-google']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).createMany([
		{
			user: 'user-ada',
			kind: 'mail-link',
			email: '7A0D2C34-5B1E-4F6A-9C8D-000000000001',
		},
		{
			user: { id: 'user-ada' },
			kind: 'mail-link',
			email: { id: '7a0d2c34-5b1e-4f6a-9c8d-000000000002' },
			value: '7A0D2C34-5B1E-4F6A-9C8D-000000000002',
			user_verified: null,
		},
		{ user: 'user-ada', kind: 'google', value: 'g-1' },
	] as any);

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[
			{
				user: 'user-ada',
				kind: 'mail-link',
				email: '7A0D2C34-5B1E-4F6A-9C8D-000000000001',
				value: '7a0d2c34-5b1e-4f6a-9c8d-000000000001',
				user_verified: 'user-admin',
			},
			{
				user: { id: 'user-ada' },
				kind: 'mail-link',
				email: { id: '7a0d2c34-5b1e-4f6a-9c8d-000000000002' },
				value: '7a0d2c34-5b1e-4f6a-9c8d-000000000002',
				user_verified: null,
			},
			{ user: 'user-ada', kind: 'google', value: 'g-1' },
		],
		{},
	]]);

	expect(tracker.history.select).toMatchObject([{
		sql: 'select "id", "user" from "directus_user_emails"'
			+ ' where "id" in ($1, $2)',
		bindings: [
			'7A0D2C34-5B1E-4F6A-9C8D-000000000001',
			'7a0d2c34-5b1e-4f6a-9c8d-000000000002',
		],
	}]);
});

test.each([
	[
		{ value: 'ada@example.com' },
		'A mail-link identity needs the "email" it proves',
	],
	[
		{ email: null },
		'A mail-link identity needs the "email" it proves',
	],
	[
		{ email: { address: 'ada@example.com' } },
		'A mail-link identity needs the "email" it proves',
	],
	[
		{ email: 'ada@example.com' },
		'The address "ada@example.com" isn\'t one of the account\'s',
	],
	[
		{ email: '7a0d2c34-5b1e-4f6a-9c8d-00000000000b' },
		'The address "7a0d2c34-5b1e-4f6a-9c8d-00000000000b" isn\'t one of the'
		+ ' account\'s',
	],
	[
		{ email: '7a0d2c34-5b1e-4f6a-9c8d-00000000000c' },
		'The address "7a0d2c34-5b1e-4f6a-9c8d-00000000000c" isn\'t one of the'
		+ ' account\'s',
	],
	[
		{
			email: '7a0d2c34-5b1e-4f6a-9c8d-000000000001',
			value: 'ada@example.com',
		},
		'The "value" of a mail-link identity is the id of its address, not'
		+ ' "ada@example.com"',
	],
])('an admin\'s mail-link identity holding %j is refused (246 A): %s', async (
	sentKeys,
	refusedReason,
) => {
	tracker.on.select('"directus_user_emails"').response([
		{ id: '7a0d2c34-5b1e-4f6a-9c8d-000000000001', user: 'user-ada' },
		{ id: '7a0d2c34-5b1e-4f6a-9c8d-00000000000b', user: 'user-bob' },
	]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).createMany([
		{ user: 'user-ada', kind: 'mail-link', ...sentKeys },
	] as any)).rejects.toStrictEqual(
		new InvalidPayloadError({ reason: refusedReason }),
	);

	expect(superCreateMany).not.toHaveBeenCalled();
});

test.each([
	{
		user: '3f1c9a52-7d4e-4b86-a1c0-5e8d2b7f6a94',
		kind: 'google',
		value: 'g-1',
		user_verified: 'home',
	},
	{
		user: '3f1c9a52-7d4e-4b86-a1c0-5e8d2b7f6a94',
		kind: 'mail-link',
		email: '7a0d2c34-5b1e-4f6a-9c8d-000000000001',
		user_verified: 'home',
	},
])('an identity verified by a user that is no uuid is refused: %j', async (
	identityRow,
) => {
	tracker.on.select('"directus_user_emails"').response([{
		id: '7a0d2c34-5b1e-4f6a-9c8d-000000000001',
		user: '3f1c9a52-7d4e-4b86-a1c0-5e8d2b7f6a94',
	}]);

	tracker.on.insert('"directus_user_identities"').response([]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema: new SchemaBuilder()
			.collection('directus_users', (c) => {
				c.field('id').uuid()
					.primary();
			})
			.collection('directus_user_identities', (c) => {
				c.field('id').uuid()
					.primary();

				c.field('user').uuid();
				c.field('kind').string();
				c.field('value').string();
				c.field('email').uuid();
				c.field('user_verified').uuid();
			})
			.build(),
		accountability: { user: 'user-admin', admin: true } as any,
	}).createMany([identityRow] as any)).rejects.toStrictEqual(
		new InvalidPayloadError({
			reason: 'Primary key of directus_users must be a uuid instead of "home"',
		}),
	);
});

test('an admin\'s identity writing its address nested is refused', async () => {
	vi.spyOn(ItemsService.prototype, 'createMany').mockResolvedValue([]);

	const opts: MutationOptions = {};

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).createMany([
		{
			user: 'user-ada',
			kind: 'google',
			value: 'g-1',
			email: { address: 'ada@example.com', user: 'user-bob' },
		},
	] as any, opts);

	expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
		reason: 'The "email" of an identity is the id of an address, not'
			+ ' {"address":"ada@example.com","user":"user-bob"}',
	}));
});

test(oneLine`
	an admin's own mail-link identity from a session that proved nothing lately
	asks to reauthenticate, not for its missing value (246 A)
`, async () => {
	tracker.on.select('directus_sessions').response(undefined);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue([]);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: {
			user: 'user-admin',
			admin: true,
			session: 'session-admin',
		} as any,
	}).createMany([{
		user: 'user-admin',
		kind: 'mail-link',
		email: '7a0d2c34-5b1e-4f6a-9c8d-000000000001',
	}] as any)).rejects.toStrictEqual(new ReauthenticationRequiredError());

	expect(superCreateMany).not.toHaveBeenCalled();
});

test('the api\'s own mail-link identity is written as sent', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['proof-one']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-ada', kind: 'mail-link', value: 'email-1', email: 'email-1' },
	]);

	expect(superCreateMany.mock.calls).toStrictEqual([[
		[{
			user: 'user-ada',
			kind: 'mail-link',
			value: 'email-1',
			email: 'email-1',
		}],
		{},
	]]);

	expect(tracker.history.select).toStrictEqual([]);
});

test(oneLine`
	an imported mail-link identity keeps its date, a row a filter cancelled
	none, and the actions fire once committed (246 A)
`, async () => {
	tracker.on.select('"directus_user_emails"').response([
		{ id: '7a0d2c34-5b1e-4f6a-9c8d-000000000001', user: 'user-ada' },
		{ id: '7a0d2c34-5b1e-4f6a-9c8d-000000000002', user: 'user-ada' },
	]);

	tracker.on.update('directus_user_identities').response(1);

	vi.spyOn(ItemsService.prototype, 'createMany')
		.mockImplementation(async (_data, opts) => {
			opts!.bypassEmitAction?.({
				event: 'items.create',
				meta: { key: 'proof-two' },
				context: {} as any,
			});

			return [null, 'proof-two'] as any;
		});

	const transactionStates: string[][] = [];

	vi.mocked(fireNestedActionEvents).mockImplementationOnce(async () => {
		transactionStates.push(
			tracker.history.transactions.map(({ state }) => state),
		);
	});

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).createMany([
		{
			user: 'user-ada',
			kind: 'mail-link',
			email: '7a0d2c34-5b1e-4f6a-9c8d-000000000001',
			date_created: '2026-11-01T09:00:00.000Z',
		},
		{
			user: 'user-ada',
			kind: 'mail-link',
			email: '7a0d2c34-5b1e-4f6a-9c8d-000000000002',
			date_created: '2026-11-02T09:00:00.000Z',
		},
	])).resolves.toStrictEqual([null, 'proof-two']);

	expect(tracker.history.update).toMatchObject([{
		sql: 'update "directus_user_identities" set "date_created" = $1'
			+ ' where "id" = $2',
		bindings: ['2026-11-02T09:00:00.000Z', 'proof-two'],
	}]);

	expect(transactionStates).toStrictEqual([['committed']]);

	expect(vi.mocked(fireNestedActionEvents).mock.calls).toStrictEqual([[
		[{ event: 'items.create', meta: { key: 'proof-two' }, context: {} }],
	]]);
});

test('an import whose date fails rolls its identity back (246 A)', async () => {
	tracker.on.select('"directus_user_emails"').response([
		{ id: '7a0d2c34-5b1e-4f6a-9c8d-000000000001', user: 'user-ada' },
	]);

	tracker.on.update('directus_user_identities')
		.simulateError('connection lost');

	vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['proof-one']);

	await expect(new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).createMany([{
		user: 'user-ada',
		kind: 'mail-link',
		email: '7a0d2c34-5b1e-4f6a-9c8d-000000000001',
		date_created: '2026-11-01T09:00:00.000Z',
	}])).rejects.toThrow('connection lost');

	expect(tracker.history.transactions.map(({ state }) => state))
		.toStrictEqual(['rolled back']);

	expect(fireNestedActionEvents).not.toHaveBeenCalled();
});

test.each([
	['kind', 'github', 'You can\'t change the "kind" value manually'],
	['value', 'g-2', 'You can\'t change the "value" value manually'],
	['user', 'user-bob', 'You can\'t change the "user" value manually'],
	['email', 'email-bob', 'You can\'t change the "email" value manually'],
	['contact', true, 'You can\'t change the "contact" value manually'],
	['auth_data', {}, 'You can\'t change the "auth_data" value manually'],
])('an admin\'s write of an identity\'s %s is refused (168 A)', async (
	fieldName,
	fieldValue,
	refusedReason,
) => {
	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-1', 'identity-2']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).updateGroups([{
		keys: ['identity-1', 'identity-2'],
		data: { id: 'identity-1', [fieldName]: fieldValue } as any,
	}]);

	expect(superUpdateGroups.mock.calls).toStrictEqual([[
		[{
			keys: ['identity-1', 'identity-2'],
			data: { id: 'identity-1', [fieldName]: fieldValue },
		}],
		{
			preMutationErrorsByKey: new Map([
				['identity-1', new InvalidPayloadError({ reason: refusedReason })],
				['identity-2', new InvalidPayloadError({ reason: refusedReason })],
			]),
		},
	]]);
});

test('a refused write keeps the error its key has already', async () => {
	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-1']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).updateGroups([{
		keys: ['identity-1'],
		data: { value: 'g-2' },
	}], {
		preMutationErrorsByKey: new Map([
			['identity-1', new InvalidPayloadError({ reason: 'Parent refused' })],
		]) as any,
	});

	expect(superUpdateGroups.mock.calls).toStrictEqual([[
		[{ keys: ['identity-1'], data: { value: 'g-2' } }],
		{
			preMutationErrorsByKey: new Map([
				['identity-1', new InvalidPayloadError({ reason: 'Parent refused' })],
			]),
		},
	]]);
});

test('a nested write naming an identity by its id alone passes', async () => {
	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-1']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).updateGroups([{ keys: ['identity-1'], data: { id: 'identity-1' } }]);

	expect(superUpdateGroups.mock.calls).toStrictEqual([[
		[{ keys: ['identity-1'], data: { id: 'identity-1' } }],
		{},
	]]);
});

test('the api\'s own write of an identity\'s SSO fields goes through', async () => {
	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-1']);

	await expect(new UserIdentitiesService({ knex: db, schema }).updateGroups([{
		keys: ['identity-1'],
		data: { auth_data: { refreshToken: 'rt-2' } } as any,
	}])).resolves.toStrictEqual(['identity-1']);

	expect(superUpdateGroups.mock.calls).toStrictEqual([[
		[{
			keys: ['identity-1'],
			data: { auth_data: { refreshToken: 'rt-2' } },
		}],
		{},
	]]);

	// A rotated refresh token changes no read
	expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls).toStrictEqual([]);
});

test('an identity pointed at its address flushes the cache', async () => {
	vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue(['identity-1']);

	await new UserIdentitiesService({ knex: db, schema }).updateGroups([{
		keys: ['identity-1'],
		data: { email: 'email-ada' } as any,
	}], { emitEvents: false });

	expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls)
		.toStrictEqual([[db, null, { emitEvents: false }]]);
});

test('an identity created flushes the response cache', async () => {
	vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-1']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-ada', kind: 'google', value: 'g-1' },
	] as any, { emitEvents: false });

	expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls)
		.toStrictEqual([[db, null, { emitEvents: false }]]);
});

test('an identity deleted flushes the response cache', async () => {
	vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValue(['identity-1']);

	await new UserIdentitiesService({ knex: db, schema })
		.deleteMany(['identity-1'], { emitEvents: false });

	expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls)
		.toStrictEqual([[db, null, { emitEvents: false }]]);
});

test('an admin\'s import of a login identity keeps its date (247 C)', async () => {
	tracker.on.select('"directus_user_emails"').response([
		{ id: '7a0d2c34-5b1e-4f6a-9c8d-000000000001', user: 'user-ada' },
	]);

	tracker.on.update('directus_user_identities').response(1);

	vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['google-ada']);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).createMany([{
		user: 'user-ada',
		kind: 'google',
		value: 'g-1',
		email: '7a0d2c34-5b1e-4f6a-9c8d-000000000001',
		date_created: '2026-11-01T09:00:00.000Z',
	}]);

	expect(tracker.history.update).toMatchObject([{
		sql: 'update "directus_user_identities" set "date_created" = $1'
			+ ' where "id" = $2',
		bindings: ['2026-11-01T09:00:00.000Z', 'google-ada'],
	}]);
});

test(oneLine`
	a login identity naming another account's address is refused (247 C)
`, async () => {
	tracker.on.select('"directus_user_emails"').response([
		{ id: '7a0d2c34-5b1e-4f6a-9c8d-000000000001', user: 'user-bob' },
	]);

	vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['google-ada']);

	const opts: MutationOptions = {};

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).createMany([{
		user: 'user-ada',
		kind: 'google',
		value: 'g-1',
		email: '7a0d2c34-5b1e-4f6a-9c8d-000000000001',
	}], opts);

	expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
		reason: 'The address "7a0d2c34-5b1e-4f6a-9c8d-000000000001" isn\'t one of'
			+ ' the account\'s',
	}));
});

test('an identity stored as sent is left unwritten (247 C)', async () => {
	tracker.on.select('"directus_user_identities"').response([{
		id: '1d000000-0000-4000-8000-000000000001',
		user: 'user-ada',
		kind: 'google',
		value: 'g-1',
		scope: 'openid',
	}]);

	const superUpdateGroups = vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue([]);

	await new UserIdentitiesService({
		knex: db,
		schema,
		accountability: { user: 'user-admin', admin: true } as any,
	}).updateGroups([{
		keys: ['1d000000-0000-4000-8000-000000000001'],
		data: { kind: 'google', value: 'g-1', scope: 'openid' },
	}]);

	expect(superUpdateGroups.mock.calls).toStrictEqual([[
		[{ keys: ['1d000000-0000-4000-8000-000000000001'], data: {} }],
		{},
	]]);

	expect(flushResponseCacheAfterCommit).not.toHaveBeenCalled();
});

test('a masked auth_data is stored by no writer (247 C)', async () => {
	vi.spyOn(ItemsService.prototype, 'createMany').mockResolvedValue(['google']);
	vi.spyOn(ItemsService.prototype, 'updateGroups').mockResolvedValue(['google']);

	const createOpts: MutationOptions = {};
	const updateOpts: MutationOptions = {};
	const identitiesService = new UserIdentitiesService({ knex: db, schema });

	await identitiesService.createMany([{
		user: 'user-ada',
		kind: 'google',
		value: 'g-1',
		auth_data: '**********' as any,
	}], createOpts);

	await identitiesService.updateGroups([{
		keys: ['google'],
		data: { auth_data: '**********' as any },
	}], updateOpts);

	const maskRefusal = new InvalidPayloadError({
		reason: '"auth_data" holds the mask of a secret, not its value:'
			+ ' leave it out',
	});

	expect(createOpts.preMutationError).toStrictEqual(maskRefusal);

	expect(updateOpts.preMutationErrorsByKey)
		.toStrictEqual(new Map([['google', maskRefusal]]));
});
