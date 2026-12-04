import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, expect, test, vi } from 'vitest';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import { ItemsService, UserIdentitiesService } from './index.js';

vi.mock('../../src/database/index', () => {
	return {
		default: vi.fn(),
		getDatabaseForAccountability: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('postgres'),
	};
});

vi.mock('../utils/clear-caches-after-commit.js', async (importOriginal) => {
	return {
		...await importOriginal<object>(),
		flushResponseCacheAfterCommit: vi.fn(),
	};
});

vi.mock('@directus/env', () => {
	return {
		useEnv: vi.fn().mockReturnValue({
			AUTH_PROVIDERS: [],
			EMAIL_TEMPLATES_PATH: './templates',
		}),
	};
});

const schema = new SchemaBuilder()
	.collection('directus_users', (c) => {
		c.field('id').uuid()
			.primary();
	})
	.collection('directus_user_identities', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('kind').string();
		c.field('primary').boolean();
	})
	.build();

// Its own file: knex locks rows only on a dialect, and a pg mock client
// turns every mock client of the file to pg
const pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(pgDatabase);
const service = new UserIdentitiesService({ knex: pgDatabase, schema });

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
	vi.mocked(flushResponseCacheAfterCommit).mockClear();
});

test('refuses rewriting the value of an identity', async () => {
	await expect(service.updateAccountIdentity(
		'user-id-1',
		'identity-id-1',
		{ value: 'new@example.com' },
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: `You can't change the "value" value manually`,
	}));

	expect(tracker.history.select).toStrictEqual([]);
});

test('refuses any key but primary (point 6 C)', async () => {
	await expect(service.updateAccountIdentity(
		'user-id-1',
		'identity-id-1',
		{ verified: true },
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: `You can't change the "verified" value manually`,
	}));

	expect(tracker.history.select).toStrictEqual([]);
});

test('refuses a primary flag sent as a string (point 18 A)', async () => {
	await expect(service.updateAccountIdentity(
		'user-id-1',
		'identity-id-1',
		{ primary: 'false' as any },
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: '"primary" must be a boolean',
	}));

	expect(tracker.history.select).toStrictEqual([]);
});

test('refuses an identity of another account', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: 'identity-id-1', primary: true },
	]);

	await expect(service.updateAccountIdentity(
		'user-id-1',
		'identity-id-9',
		{ primary: true },
	)).rejects.toStrictEqual(new ForbiddenError({
		reason: `The identity "identity-id-9" isn't one of the account's`,
	}));
});

test('flags an identity primary, the service unflagging the others', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000a1' },
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000a2' },
	]);

	const updateMany = vi.spyOn(ItemsService.prototype, 'updateMany');

	const updateOne = vi.spyOn(ItemsService.prototype, 'updateOne')
		.mockResolvedValue('8e2b4c10-5d3a-4f6e-9a7b-0000000000a2');

	await service.updateAccountIdentity(
		'user-id-1',
		'8e2b4c10-5d3a-4f6e-9a7b-0000000000a2',
		{ primary: true },
	);

	// Rule 17 A: UserIdentitiesService.validateGroupsToUpdate unflags them
	expect(updateMany).not.toHaveBeenCalled();

	expect(updateOne).toHaveBeenCalledWith(
		'8e2b4c10-5d3a-4f6e-9a7b-0000000000a2',
		{ primary: true },
	);
});

test('refuses unflagging the account\'s primary identity (101 A)', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000b1', primary: false },
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000b2', primary: true },
	]);

	const updateOne = vi.spyOn(ItemsService.prototype, 'updateOne');

	await expect(service.updateAccountIdentity(
		'user-id-1',
		'8e2b4c10-5d3a-4f6e-9a7b-0000000000b2',
		{ primary: false },
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'The identity "8e2b4c10-5d3a-4f6e-9a7b-0000000000b2" is the'
			+ ' account\'s primary identity: flag another one primary instead',
	}));

	expect(updateOne).not.toHaveBeenCalled();
});

test('unflags an identity not flagged primary', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000b1', primary: true },
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000b2', primary: false },
	]);

	const updateOne = vi.spyOn(ItemsService.prototype, 'updateOne')
		.mockResolvedValue('8e2b4c10-5d3a-4f6e-9a7b-0000000000b2');

	await service.updateAccountIdentity(
		'user-id-1',
		'8e2b4c10-5d3a-4f6e-9a7b-0000000000b2',
		{ primary: false },
	);

	expect(updateOne).toHaveBeenCalledWith(
		'8e2b4c10-5d3a-4f6e-9a7b-0000000000b2',
		{ primary: false },
	);
});

test('writes nothing for an empty payload on an own identity', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000c1', primary: true },
	]);

	const updateMany = vi.spyOn(ItemsService.prototype, 'updateMany');
	const updateOne = vi.spyOn(ItemsService.prototype, 'updateOne');

	await service.updateAccountIdentity(
		'user-id-1',
		'8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
		{},
	);

	expect(updateMany).not.toHaveBeenCalled();
	expect(updateOne).not.toHaveBeenCalled();
});

test('flushes the response cache once on a removal (point 3 A)', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000e1', user: 'user-id-1' },
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000e2', user: 'user-id-1' },
	]);

	vi.spyOn(ItemsService.prototype, 'deleteMany')
		.mockResolvedValueOnce(['8e2b4c10-5d3a-4f6e-9a7b-0000000000e1']);

	await service.removeAccountIdentity(
		'user-id-1',
		'8e2b4c10-5d3a-4f6e-9a7b-0000000000e1',
	);

	expect(flushResponseCacheAfterCommit).toHaveBeenCalledTimes(1);
});

test('flushes the response cache once for a primary flag (point 3 A)', async () => {
	tracker.on.select('directus_user_identities').response([
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000e1', primary: true },
		{ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000e2', primary: false },
	]);

	vi.spyOn(ItemsService.prototype, 'updateGroups')
		.mockResolvedValue([]);

	await service.updateAccountIdentity(
		'user-id-1',
		'8e2b4c10-5d3a-4f6e-9a7b-0000000000e2',
		{ primary: true },
	);

	// Rule 17 A: updateIdentity writes the flag alone, its update unflags
	expect(flushResponseCacheAfterCommit).toHaveBeenCalledTimes(1);
});
