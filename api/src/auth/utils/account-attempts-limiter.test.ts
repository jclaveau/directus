import { useEnv } from '@directus/env';
import { HitRateLimitError } from '@directus/errors';
import { RateLimiterRes } from 'rate-limiter-flexible';
import { afterEach, expect, test, vi } from 'vitest';
import { createRateLimiter } from '../../rate-limiter.js';
import { SettingsService } from '../../services/settings.js';
import {
	resetAccountAttempts,
	spendAccountAttempt,
} from './account-attempts-limiter.js';

const mockedDeps = vi.hoisted(() => {
	return {
		rateLimiter: { points: 0, consume: vi.fn(), set: vi.fn() },
		readSettings: vi.fn(),
	};
});

vi.mock('@directus/env', () => {
	return {
		useEnv: vi.fn(() => ({ ACCOUNT_ATTEMPTS_TTL: '1h' })),
	};
});

vi.mock('../../rate-limiter.js', () => {
	return {
		createRateLimiter: vi.fn(() => mockedDeps.rateLimiter),
	};
});

vi.mock('../../services/settings.js', () => {
	return {
		SettingsService: vi.fn(function () {
			return { readSingleton: mockedDeps.readSettings };
		}),
	};
});

afterEach(() => {
	vi.useRealTimers();
	mockedDeps.rateLimiter.points = 0;
	mockedDeps.rateLimiter.consume.mockReset();
	mockedDeps.rateLimiter.set.mockReset();
	mockedDeps.readSettings.mockReset();
});

// First: the limiter of a kind is kept once made
test('refuses a window that is no duration, naming it', async () => {
	vi.mocked(useEnv, { partial: true })
		.mockReturnValueOnce({ ACCOUNT_ATTEMPTS_TTL: 'soon' });

	mockedDeps.readSettings.mockResolvedValueOnce({ auth_login_attempts: 3 });

	await expect(spendAccountAttempt({} as any, 'password-check', 'user-ada'))
		.rejects.toStrictEqual(
			new Error('ACCOUNT_ATTEMPTS_TTL "soon" is not a duration'),
		);

	expect(vi.mocked(createRateLimiter).mock.calls).toStrictEqual([]);
});

test('spends one attempt of the settings, in the window of the env', async () => {
	mockedDeps.readSettings.mockResolvedValueOnce({ auth_login_attempts: 3 });

	await spendAccountAttempt(
		{ knex: 'knex', schema: 'schema' } as any,
		'password-check',
		'user-ada',
	);

	expect(vi.mocked(createRateLimiter).mock.calls).toStrictEqual([
		[
			'RATE_LIMITER',
			{
				keyPrefix: 'rate-limiter-password-check',
				duration: 3600,
				blockDuration: 0,
				execEvenly: false,
				inMemoryBlockOnConsumed: 0,
			},
		],
	]);

	expect(vi.mocked(SettingsService).mock.calls.at(-1)).toStrictEqual([
		{ knex: 'knex', schema: 'schema' },
	]);

	expect(mockedDeps.readSettings.mock.calls).toStrictEqual([
		[{ fields: ['auth_login_attempts'] }],
	]);

	expect(mockedDeps.rateLimiter.points).toBe(3);

	expect(mockedDeps.rateLimiter.consume.mock.calls).toStrictEqual([
		['user-ada'],
	]);
});

test.each([{ auth_login_attempts: null }, {}])(
	'counts nothing with the settings %j',
	async (storedSettings) => {
		mockedDeps.readSettings.mockResolvedValueOnce(storedSettings);

		await spendAccountAttempt({} as any, 'password-check', 'user-ada');

		expect(mockedDeps.rateLimiter.consume).not.toHaveBeenCalled();
	},
);

test('refuses a spent count until its reset', async () => {
	vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });
	mockedDeps.readSettings.mockResolvedValueOnce({ auth_login_attempts: 3 });

	mockedDeps.rateLimiter.consume.mockRejectedValueOnce(
		new RateLimiterRes(0, 60_000),
	);

	await expect(
		spendAccountAttempt({} as any, 'password-check', 'user-ada'),
	).rejects.toStrictEqual(new HitRateLimitError({
		limit: 3,
		reset: new Date(1_764_460_860_000),
	}));
});

test('rethrows a limiter that fails', async () => {
	mockedDeps.readSettings.mockResolvedValueOnce({ auth_login_attempts: 3 });
	mockedDeps.rateLimiter.consume.mockRejectedValueOnce(new Error('redis down'));

	await expect(
		spendAccountAttempt({} as any, 'password-check', 'user-ada'),
	).rejects.toStrictEqual(new Error('redis down'));
});

test('resets a count to 0 for the window of the env', async () => {
	await resetAccountAttempts('password-check', 'user-ada');

	expect(mockedDeps.rateLimiter.set.mock.calls).toStrictEqual([
		['user-ada', 0, 3600],
	]);
});
