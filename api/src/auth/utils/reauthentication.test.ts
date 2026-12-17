import { ReauthenticationRequiredError } from '@directus/errors';
import { oneLine } from '@directus/utils';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
	readReauthenticationExpiry,
	readReauthenticationTtl,
	recordDigestReauthentication,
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
		tracker.on.select('directus_sessions').response({ token: 'ada-session' });

		await expect(refuseStaleReauthentication(db, {
			user: 'ada',
			session: 'ada-session',
		} as never, ['ada'])).resolves.toBeUndefined();

		expect(tracker.history.select).toMatchObject([
			{
				sql: oneLine`
					select "token" from "directus_sessions"
					where "token" = ? and "user" = ? and "expires" >= ?
					and "last_reauthentication" >= ? limit ?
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

		expect(tracker.history.select).toMatchObject([
			{
				sql: oneLine`
					select "last_reauthentication" from "directus_sessions"
					where "token" = ? and "user" = ? and "expires" >= ?
					and "last_reauthentication" >= ? limit ?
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

describe('recordReauthentication', () => {
	test('writes now on the live session of the user', async () => {
		tracker.on.update('directus_sessions').response(1);

		await expect(recordReauthentication(db, 'ada-session', 'ada'))
			.resolves.toBeUndefined();

		expect(tracker.history.update).toMatchObject([
			{
				sql: oneLine`
					update "directus_sessions" set "last_reauthentication" = ?
					where "token" = ? and "user" = ? and "expires" >= ?
				`,
				bindings: [
					new Date(1_764_460_800_000),
					'ada-session',
					'ada',
					new Date(1_764_460_800_000),
				],
			},
		]);
	});

	test('refuses a session that is not the user\'s live one', async () => {
		tracker.on.update('directus_sessions').response(0);

		await expect(recordReauthentication(db, 'bob-session', 'ada'))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());
	});

	test('refuses a request with no session', async () => {
		await expect(recordReauthentication(db, undefined, 'ada'))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(tracker.history.update).toEqual([]);
	});
});

// 5 A: an SSO proof's cookie names its session by digest, never by token
describe('recordDigestReauthentication (5 A)', () => {
	test('writes now on the live session the digest names', async () => {
		tracker.on.select('directus_sessions').response([
			{ token: 'bob-session' },
			{ token: 'ada-session' },
		]);

		tracker.on.update('directus_sessions').response(1);

		await expect(recordDigestReauthentication(
			db,
			'ca0395ac494fa26e9f953c426b422a579c281af2f0f9a62044233e28fc21125a',
			'ada',
		)).resolves.toBeUndefined();

		expect(tracker.history.select).toMatchObject([
			{
				sql: oneLine`
					select "token" from "directus_sessions"
					where "user" = ? and "expires" >= ?
				`,
				bindings: ['ada', new Date(1_764_460_800_000)],
			},
		]);

		expect(tracker.history.update).toMatchObject([
			{
				bindings: [
					new Date(1_764_460_800_000),
					'ada-session',
					'ada',
					new Date(1_764_460_800_000),
				],
			},
		]);
	});

	test('refuses a digest naming no live session of the user', async () => {
		tracker.on.select('directus_sessions').response([{ token: 'bob-session' }]);

		await expect(recordDigestReauthentication(
			db,
			'ca0395ac494fa26e9f953c426b422a579c281af2f0f9a62044233e28fc21125a',
			'ada',
		)).rejects.toStrictEqual(new ReauthenticationRequiredError());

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
