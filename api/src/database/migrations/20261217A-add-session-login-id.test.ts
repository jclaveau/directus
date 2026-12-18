import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { down, up } from './20261217A-add-session-login-id.js';

vi.mock('node:crypto', async (importOriginal) => {
	return {
		...await importOriginal<typeof import('node:crypto')>(),
		randomUUID: vi.fn()
			.mockReturnValueOnce('6a6a6a6a-0000-4000-8000-000000000001')
			.mockReturnValueOnce('6a6a6a6a-0000-4000-8000-000000000002'),
	};
});

const db = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
});

describe('up (6 A)', () => {
	it('adds the login of each session, one per open session', async () => {
		tracker.on.select('directus_sessions').response([
			{ token: 'ada-session' },
			{ token: 'bob-session' },
		]);

		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.any.map((query) => {
			return [query.sql, query.bindings];
		})).toStrictEqual([
			['alter table "directus_sessions" add column "login_id" uuid null', []],
			[
				'update "directus_sessions" set "login_id" = $1 where "token" = $2',
				['6a6a6a6a-0000-4000-8000-000000000001', 'ada-session'],
			],
			[
				'update "directus_sessions" set "login_id" = $1 where "token" = $2',
				['6a6a6a6a-0000-4000-8000-000000000002', 'bob-session'],
			],
		]);
	});
});

describe('down (6 A)', () => {
	it('drops the login of the sessions', async () => {
		tracker.on.any(() => true).response([]);

		await down(db);

		expect(tracker.history.any.map((query) => query.sql)).toStrictEqual([
			'alter table "directus_sessions" drop column "login_id"',
		]);
	});
});
