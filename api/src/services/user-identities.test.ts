import { InvalidPayloadError, RecordNotUniqueError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import { FailedValidationError } from '@directus/validation';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, expect, test, vi } from 'vitest';
import { ItemsService } from './items.js';
import { UserIdentitiesService } from './user-identities.js';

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
});

test('an extension deleting the account\'s last identity is refused', async () => {
	tracker.on.select('select distinct "user"').response([]);

	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-email', user: 'user-own' },
	]);

	const superDeleteMany = vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValue(['identity-own-email']);

	await new UserIdentitiesService({ knex: db, schema })
		.deleteMany(['identity-own-email']);

	// As ItemsService.deleteMany throws a stored refusal
	expect(superDeleteMany).toHaveBeenCalledWith(['identity-own-email'], {
		preMutationError: new InvalidPayloadError({
			reason: 'The identity "identity-own-email" is the account\'s last'
				+ ' identity',
		}),
	});
});

test('an identity of an account holding others is deleted', async () => {
	tracker.on.select('select distinct "user"').response([{ user: 'user-own' }]);

	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-own-github', user: 'user-own' },
	]);

	const superDeleteMany = vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValue(['identity-own-github']);

	await new UserIdentitiesService({ knex: db, schema })
		.deleteMany(['identity-own-github']);

	expect(superDeleteMany).toHaveBeenCalledWith(['identity-own-github'], {});
});

test('keys no row holds are left to the delete', async () => {
	tracker.on.select('directus_user_identities').response([]);

	const superDeleteMany = vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValue([]);

	await new UserIdentitiesService({ knex: db, schema })
		.deleteMany(['identity-gone']);

	expect(superDeleteMany).toHaveBeenCalledWith(['identity-gone'], {});
	expect(tracker.history.select.length).toBe(1);
});

test('an address another account holds, case aside, is refused', async () => {
	tracker.on.select('directus_user_identities').response([
		{ value: 'own@example.com' },
	]);

	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-other', kind: 'email', value: 'Own@Example.com' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-other', kind: 'email', value: 'Own@Example.com' }],
		{
			preMutationError: new RecordNotUniqueError({
				collection: 'directus_user_identities',
				field: 'value',
				value: '[own@example.com]',
			}),
		},
	);

	expect(tracker.history.select[0]!.bindings).toEqual([
		'email',
		'own@example.com',
	]);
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
			{ user: 'user-own', kind: 'email', value: 'new@example.com' },
			{ user: 'user-other', kind: 'email', value: 'NEW@example.com' },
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
		[{ user: 'user-own', kind: 'email', value: 'not-an-address' }],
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

test('an SSO identity is created unchecked', async () => {
	const superCreateMany = vi.spyOn(ItemsService.prototype, 'createMany')
		.mockResolvedValue(['identity-new']);

	await new UserIdentitiesService({ knex: db, schema }).createMany([
		{ user: 'user-own', kind: 'github', value: '12345' },
	]);

	expect(superCreateMany).toHaveBeenCalledWith(
		[{ user: 'user-own', kind: 'github', value: '12345' }],
		{},
	);

	expect(tracker.history.select).toEqual([]);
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
