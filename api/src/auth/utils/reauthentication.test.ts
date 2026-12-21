import { ReauthenticationRequiredError } from '@directus/errors';
import { oneLine } from '@directus/utils';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
	hasLiveLoginSession,
	isUserActive,
	readReauthenticationExpiry,
	readLoginId,
	readReauthenticationTtl,
	recordLoginReauthentication,
	recordReauthentication,
	refuseStaleReauthentication,
} from './reauthentication.js';

const mockedEnv = vi.hoisted(() => {
	return { REAUTHENTICATION_TTL: '5m' } as Record<string, unknown>;
});

vi.mock('@directus/env', () => {
	return { useEnv: () => mockedEnv };
});

const db = knex.default({ client: MockClient });
const tracker = createTracker(db);

beforeEach(() => {
	vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });
});

afterEach(() => {
	tracker.reset();
	vi.useRealTimers();
	mockedEnv['REAUTHENTICATION_TTL'] = '5m';
});

describe('refuseStaleReauthentication', () => {
	test('passes a session that proved its user within the TTL', async () => {
		tracker.on.select('directus_sessions').response({
			last_reauthentication: new Date(1_764_460_740_000),
		});

		await expect(refuseStaleReauthentication(db, {
			user: 'ada',
			session: 'ada-session',
		} as never, ['ada'])).resolves.toBeUndefined();

		// 6 A: any session of its login holds the proof
		expect(tracker.history.select).toMatchObject([
			{
				sql: oneLine`
					select "proof"."last_reauthentication"
					from "directus_sessions" as "session"
					inner join "directus_sessions" as "proof"
					on "proof"."login_id" = "session"."login_id"
					where "session"."token" = ? and "session"."user" = ?
					and "session"."expires" >= ?
					and "proof"."last_reauthentication" >= ?
					order by "proof"."last_reauthentication" desc limit ?
				`,
				bindings: [
					'ada-session',
					'ada',
					new Date(1_764_460_800_000),
					new Date(1_764_460_500_000),
					1,
				],
			},
		]);
	});

	test('refuses a session with no proof within the TTL', async () => {
		tracker.on.select('directus_sessions').response(undefined);

		await expect(refuseStaleReauthentication(db, {
			user: 'ada',
			session: 'ada-session',
		} as never, ['ada'])).rejects
			.toStrictEqual(new ReauthenticationRequiredError());
	});

	test('refuses a static token, which has no session (158 A)', async () => {
		await expect(refuseStaleReauthentication(db, {
			user: 'ada',
			session: undefined,
		} as never, ['ada'])).rejects
			.toStrictEqual(new ReauthenticationRequiredError());

		expect(tracker.history.select).toEqual([]);
	});

	test('refuses a write naming its own account upper-cased', async () => {
		tracker.on.select('directus_sessions').response(undefined);

		await expect(refuseStaleReauthentication(db, {
			user: '4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
			session: 'ada-session',
		} as never, ['4F1F6F0E-9A59-4C5E-8D4B-0C2A6F0D1E11'])).rejects
			.toStrictEqual(new ReauthenticationRequiredError());
	});

	test('does not check a write to another account', async () => {
		await expect(refuseStaleReauthentication(db, {
			user: 'admin',
			session: 'admin-session',
		} as never, ['ada'])).resolves.toBeUndefined();

		expect(tracker.history.select).toEqual([]);
	});

	test('does not check a write with no accountability', async () => {
		await expect(refuseStaleReauthentication(db, null, ['ada']))
			.resolves.toBeUndefined();
	});
});

describe('readReauthenticationExpiry (230 A)', () => {
	test('gives the ms left of a proof made 1 minute ago, TTL 5m', async () => {
		tracker.on.select('directus_sessions').response({
			last_reauthentication: new Date(1_764_460_740_000),
		});

		await expect(readReauthenticationExpiry(db, {
			user: 'ada',
			session: 'ada-session',
		} as never)).resolves.toBe(240_000);

		// 6 A: the latest proof of any session of its login
		expect(tracker.history.select).toMatchObject([
			{
				sql: oneLine`
					select "proof"."last_reauthentication"
					from "directus_sessions" as "session"
					inner join "directus_sessions" as "proof"
					on "proof"."login_id" = "session"."login_id"
					where "session"."token" = ? and "session"."user" = ?
					and "session"."expires" >= ?
					and "proof"."last_reauthentication" >= ?
					order by "proof"."last_reauthentication" desc limit ?
				`,
				bindings: [
					'ada-session',
					'ada',
					new Date(1_764_460_800_000),
					new Date(1_764_460_500_000),
					1,
				],
			},
		]);
	});

	test('gives the whole TTL right after a proof', async () => {
		tracker.on.select('directus_sessions').response({
			last_reauthentication: '2025-11-30T00:00:00.000Z',
		});

		await expect(readReauthenticationExpiry(db, {
			user: 'ada',
			session: 'ada-session',
		} as never)).resolves.toBe(300_000);
	});

	test('gives null with no proof within the TTL', async () => {
		tracker.on.select('directus_sessions').response(undefined);

		await expect(readReauthenticationExpiry(db, {
			user: 'ada',
			session: 'ada-session',
		} as never)).resolves.toBeNull();
	});

	test('gives null to a static token, which has no session', async () => {
		await expect(readReauthenticationExpiry(db, {
			user: 'ada',
			session: undefined,
		} as never)).resolves.toBeNull();

		expect(tracker.history.select).toEqual([]);
	});

	test('gives null with no user', async () => {
		await expect(readReauthenticationExpiry(db, null)).resolves.toBeNull();

		expect(tracker.history.select).toEqual([]);
	});
});

describe('readLoginId (6 A)', () => {
	test('reads the login of the live session of the user', async () => {
		tracker.on.select('directus_sessions').response({ login_id: 'ada-login' });

		await expect(readLoginId(db, 'ada-session', 'ada'))
			.resolves.toBe('ada-login');

		expect(tracker.history.select).toMatchObject([
			{
				sql: oneLine`
					select "login_id" from "directus_sessions"
					where "token" = ? and "user" = ? and "expires" >= ? limit ?
				`,
				bindings: ['ada-session', 'ada', new Date(1_764_460_800_000), 1],
			},
		]);
	});

	test('gives undefined for a session that is not live for the user', async () => {
		tracker.on.select('directus_sessions').response(undefined);

		await expect(readLoginId(db, 'bob-session', 'ada'))
			.resolves.toBeUndefined();
	});
});

// 451 A: a link's callback asks the login it started in
describe('hasLiveLoginSession (451 A)', () => {
	test('finds a live session of the user the login opened', async () => {
		tracker.on.select('directus_sessions').response({ token: 'ada-session' });

		await expect(hasLiveLoginSession(db, 'ada-login', 'ada')).resolves.toBe(true);

		expect(tracker.history.select).toMatchObject([
			{
				sql: oneLine`
					select "token" from "directus_sessions"
					where "login_id" = ? and "user" = ? and "expires" >= ? limit ?
				`,
				bindings: ['ada-login', 'ada', new Date(1_764_460_800_000), 1],
			},
		]);
	});

	test('finds none once the login logged out', async () => {
		tracker.on.select('directus_sessions').response(undefined);

		await expect(hasLiveLoginSession(db, 'ada-login', 'ada')).resolves.toBe(false);
	});
});

// 451 A, 38 A: a link refused once its account is suspended says so
describe('isUserActive (451 A)', () => {
	test.each([
		{ userRow: { status: 'active' }, active: true },
		{ userRow: { status: 'suspended' }, active: false },
		{ userRow: undefined, active: false },
	])('reads $userRow as active: $active', async ({ userRow, active }) => {
		tracker.on.select('directus_users').response(userRow);

		await expect(isUserActive(db, 'ada')).resolves.toBe(active);

		expect(tracker.history.select).toMatchObject([
			{
				sql: 'select "status" from "directus_users" where "id" = ? limit ?',
				bindings: ['ada', 1],
			},
		]);
	});
});

describe('recordReauthentication', () => {
	test('writes now on every live session of its login (6 A)', async () => {
		tracker.on.select('directus_sessions').response({ login_id: 'ada-login' });
		tracker.on.update('directus_sessions').response(2);

		await expect(recordReauthentication(db, 'ada-session', 'ada'))
			.resolves.toBeUndefined();

		expect(tracker.history.update).toMatchObject([
			{
				sql: oneLine`
					update "directus_sessions" set "last_reauthentication" = ?
					where "login_id" = ? and "user" = ? and "expires" >= ?
				`,
				bindings: [
					new Date(1_764_460_800_000),
					'ada-login',
					'ada',
					new Date(1_764_460_800_000),
				],
			},
		]);
	});

	test('refuses a session that is not the user\'s live one', async () => {
		tracker.on.select('directus_sessions').response(undefined);

		await expect(recordReauthentication(db, 'bob-session', 'ada'))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(tracker.history.update).toEqual([]);
	});

	test('refuses a request with no session', async () => {
		await expect(recordReauthentication(db, undefined, 'ada'))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(tracker.history.select).toEqual([]);
		expect(tracker.history.update).toEqual([]);
	});
});

// 6 A: an SSO proof's cookie names its session by its login, which a refresh
// between the start and the callback keeps
describe('recordLoginReauthentication (6 A)', () => {
	test('writes now on every live session of the login', async () => {
		tracker.on.update('directus_sessions').response(2);

		await expect(recordLoginReauthentication(db, 'ada-login', 'ada'))
			.resolves.toBeUndefined();

		expect(tracker.history.update).toMatchObject([
			{
				sql: oneLine`
					update "directus_sessions" set "last_reauthentication" = ?
					where "login_id" = ? and "user" = ? and "expires" >= ?
				`,
				bindings: [
					new Date(1_764_460_800_000),
					'ada-login',
					'ada',
					new Date(1_764_460_800_000),
				],
			},
		]);
	});

	test('refuses a login with no live session of the user', async () => {
		tracker.on.update('directus_sessions').response(0);

		await expect(recordLoginReauthentication(db, 'bob-login', 'ada'))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());
	});

	test('refuses a flow naming no login', async () => {
		await expect(recordLoginReauthentication(db, undefined, 'ada'))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(tracker.history.update).toEqual([]);
	});
});

describe('readReauthenticationTtl', () => {
	test('reads the duration in milliseconds', () => {
		expect(readReauthenticationTtl()).toBe(300_000);
	});

	test('throws on a value that is not a duration', () => {
		mockedEnv['REAUTHENTICATION_TTL'] = 'soon';

		expect(() => readReauthenticationTtl()).toThrow(
			new Error('REAUTHENTICATION_TTL "soon" is not a duration'),
		);
	});
});
