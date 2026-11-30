import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { down, up } from './20261127A-add-user-identities.js';

vi.mock('@directus/env', () => {
	return {
		useEnv: () => {
			return {
				AUTH_PROVIDERS: 'github',
				AUTH_GITHUB_DRIVER: 'oauth2',
			};
		},
	};
});

vi.mock('../index.js', () => ({ getDatabaseClient: () => 'postgres' }));

vi.mock('node:crypto', async (importOriginal) => {
	return {
		...await importOriginal<typeof import('node:crypto')>(),
		randomUUID: () => '8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
	};
});

const db = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
});

describe('up', () => {
	it('gives an SSO user its SSO identity only (point 1.3 A)', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_764_460_800_000);

		tracker.on.select('directus_users').response([{
			id: 'ada',
			email: 'ada@x.test',
			provider: 'github',
			external_identifier: '12345',
			auth_data: null,
		}]);

		tracker.on.insert('directus_user_identities').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.insert[0]!.bindings).toStrictEqual([
			null,
			new Date(1_764_460_800_000),
			'ada@x.test',
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
			'github',
			true,
			'ada',
			'12345',
			true,
		]);
	});

	it('gives a password user its password identity', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_764_460_800_000);

		tracker.on.select('directus_users').response([{
			id: 'bob',
			email: 'bob@x.test',
			provider: 'default',
			external_identifier: null,
			auth_data: null,
		}]);

		tracker.on.insert('directus_user_identities').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.insert[0]!.bindings).toStrictEqual([
			null,
			new Date(1_764_460_800_000),
			null,
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
			'password',
			true,
			'bob',
			'bob@x.test',
			false,
		]);
	});
});

describe('down', () => {
	it('copies the address back from the SSO row (point 13 A)', async () => {
		tracker.on.select(/count\(/i).response([]);

		tracker.on.select('directus_user_identities').response([{
			user: 'ada',
			kind: 'github',
			value: '12345',
			email: 'ada@x.test',
			auth_data: null,
		}]);

		tracker.on.update('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await down(db);

		expect(tracker.history.update[0]!.bindings).toStrictEqual(
			expect.arrayContaining(['github', '12345', 'ada@x.test', 'ada']),
		);
	});

	it('refuses two accounts holding one address (point 13 A)', async () => {
		tracker.on.select(/count\(/i).response([]);

		tracker.on.select('directus_user_identities').response([
			{
				user: 'ada',
				kind: 'github',
				value: '12345',
				email: 'ada@x.test',
				auth_data: null,
			},
			{
				user: 'bob',
				kind: 'password',
				value: 'ada@x.test',
				email: null,
				auth_data: null,
			},
		]);

		await expect(down(db)).rejects.toStrictEqual(new Error(
			'The users ["ada","bob"] hold the same address: give one of them'
			+ ' another address, then revert.',
		));

		expect(tracker.history.any).toStrictEqual([]);
	});

	it('refuses an address over 128 characters (point 13 A)', async () => {
		tracker.on.select(/count\(/i).response([]);

		tracker.on.select('directus_user_identities').response([{
			user: 'ann',
			kind: 'password',
			value: `${'a'.repeat(200)}@x.test`,
			email: null,
			auth_data: null,
		}]);

		await expect(down(db)).rejects.toStrictEqual(new Error(
			'The users ["ann"] hold an address over 128 characters: shorten it,'
			+ ' then revert.',
		));

		expect(tracker.history.any).toStrictEqual([]);
	});
});
