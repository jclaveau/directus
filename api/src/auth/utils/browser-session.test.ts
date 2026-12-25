import {
	ForbiddenError,
	ReauthenticationRequiredError,
} from '@directus/errors';
import { oneLine } from '@directus/utils';
import type { Request } from 'express';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import getDatabase from '../../database/index.js';
import { readProvenLinkUser } from './browser-session.js';

vi.mock('../../database/index.js', () => ({ default: vi.fn() }));

const db = knex.default({ client: MockClient });
const tracker = createTracker(db);
vi.mocked(getDatabase).mockReturnValue(db);

afterEach(() => {
	tracker.reset();
});

test('returns the session user, its session proved lately (157 A)', async () => {
	vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

	onTestFinished(() => {
		vi.useRealTimers();
	});

	tracker.on.select('directus_sessions').response({
		last_reauthentication: new Date(1_764_460_740_000),
	});

	await expect(readProvenLinkUser({
		accountability: {
			user: '0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f',
			session: 'session-token',
		},
		token: 'session-token',
		cookies: { directus_session_token: 'session-token' },
	} as unknown as Request)).resolves.toBe('0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f');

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
				'session-token',
				'0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f',
				new Date(1_764_460_800_000),
				new Date(1_764_460_500_000),
				1,
			],
		},
	]);
});

test(oneLine`
	refuses a link from a session that proved nothing lately (157 A)
`, async () => {
	tracker.on.select('directus_sessions').response(undefined);

	await expect(readProvenLinkUser({
		accountability: {
			user: '0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f',
			session: 'session-token',
		},
		token: 'session-token',
		cookies: { directus_session_token: 'session-token' },
	} as unknown as Request)).rejects
		.toStrictEqual(new ReauthenticationRequiredError());
});

test('refuses a link asked without a logged-in session', async () => {
	await expect(readProvenLinkUser({
		accountability: { user: null },
	} as unknown as Request)).rejects.toStrictEqual(new ForbiddenError({
		reason: 'Linking an identity requires a logged-in session',
	}));
});

test('refuses a link made with a query token, not the session cookie', async () => {
	await expect(readProvenLinkUser({
		accountability: { user: '0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f' },
		token: 'query-token',
		query: { access_token: 'query-token' },
		cookies: { directus_session_token: 'session-token' },
	} as unknown as Request)).rejects.toStrictEqual(new ForbiddenError({
		reason: 'Linking an identity requires a logged-in session',
	}));
});

test(oneLine`
	returns the account of an unexpired refresh-token cookie (point 134 A)
`, async () => {
	vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

	onTestFinished(() => {
		vi.useRealTimers();
	});

	tracker.on.select('last_reauthentication')
		.response({ token: 'refresh-token' });

	tracker.on.select('directus_sessions')
		.response({ user: '5b1c7e2a-3f4d-4e8a-9b0c-2d3e4f5a6b7c' });

	await expect(readProvenLinkUser({
		accountability: { user: null },
		cookies: { directus_refresh_token: 'refresh-token' },
	} as unknown as Request)).resolves.toBe('5b1c7e2a-3f4d-4e8a-9b0c-2d3e4f5a6b7c');

	expect(tracker.history.select).toMatchObject([
		{
			sql: oneLine`
				select "s"."user" from "directus_sessions" as "s"
				inner join "directus_users" as "u" on "s"."user" = "u"."id"
				where "s"."token" = ? and "s"."expires" >= ?
				and "u"."status" = ? limit ?
			`,
			bindings: [
				'refresh-token',
				new Date(1_764_460_800_000),
				'active',
				1,
			],
		},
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
				'refresh-token',
				'5b1c7e2a-3f4d-4e8a-9b0c-2d3e4f5a6b7c',
				new Date(1_764_460_800_000),
				new Date(1_764_460_500_000),
				1,
			],
		},
	]);
});

test(oneLine`
	links to the refresh-token cookie's account, not the URL token's (point 134 A)
`, async () => {
	tracker.on.select('directus_sessions')
		.response({ user: '5b1c7e2a-3f4d-4e8a-9b0c-2d3e4f5a6b7c' });

	await expect(readProvenLinkUser({
		accountability: { user: '0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f' },
		token: 'query-token',
		query: { access_token: 'query-token' },
		cookies: { directus_refresh_token: 'refresh-token' },
	} as unknown as Request)).resolves.toBe('5b1c7e2a-3f4d-4e8a-9b0c-2d3e4f5a6b7c');
});

test(oneLine`
	refuses a refresh-token cookie of no unexpired session (point 134 A)
`, async () => {
	tracker.on.select('directus_sessions').response(undefined);

	await expect(readProvenLinkUser({
		accountability: { user: null },
		cookies: { directus_refresh_token: 'expired-token' },
	} as unknown as Request)).rejects.toStrictEqual(new ForbiddenError({
		reason: 'Linking an identity requires a logged-in session',
	}));
});
