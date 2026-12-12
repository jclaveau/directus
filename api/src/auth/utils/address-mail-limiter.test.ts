import { HitRateLimitError } from '@directus/errors';
import { RateLimiterRes } from 'rate-limiter-flexible';
import { afterEach, expect, test, vi } from 'vitest';
import { createRateLimiter } from '../../rate-limiter.js';
import { SettingsService } from '../../services/settings.js';
import { spendAddressMail } from './address-mail-limiter.js';

const mockedDeps = vi.hoisted(() => {
	return {
		rateLimiter: { points: 0, consume: vi.fn() },
		readSettings: vi.fn(),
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
	mockedDeps.readSettings.mockReset();
});

test('spends one point of the budget the settings give', async () => {
	expect(vi.mocked(createRateLimiter).mock.calls).toStrictEqual([
		['RATE_LIMITER', { keyPrefix: 'identity-verification' }],
	]);

	mockedDeps.readSettings.mockResolvedValueOnce({ auth_login_attempts: 3 });

	await spendAddressMail(
		{ knex: 'knex', schema: 'schema' } as any,
		'ann@example.com',
	);

	expect(vi.mocked(SettingsService).mock.calls).toStrictEqual([
		[{ knex: 'knex', schema: 'schema' }],
	]);

	expect(mockedDeps.readSettings.mock.calls).toStrictEqual([
		[{ fields: ['auth_login_attempts'] }],
	]);

	expect(mockedDeps.rateLimiter.points).toBe(3);

	expect(mockedDeps.rateLimiter.consume.mock.calls).toStrictEqual([
		['ann@example.com'],
	]);
});

test.each([{ auth_login_attempts: null }, {}])(
	'limits nothing with the settings %j',
	async (storedSettings) => {
		mockedDeps.readSettings.mockResolvedValueOnce(storedSettings);

		await spendAddressMail({} as any, 'ann@example.com');

		expect(mockedDeps.rateLimiter.consume).not.toHaveBeenCalled();
	},
);

test('refuses a spent budget until its reset', async () => {
	vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });
	mockedDeps.readSettings.mockResolvedValueOnce({ auth_login_attempts: 3 });

	mockedDeps.rateLimiter.consume.mockRejectedValueOnce(
		new RateLimiterRes(0, 60_000),
	);

	await expect(
		spendAddressMail({} as any, 'ann@example.com'),
	).rejects.toStrictEqual(new HitRateLimitError({
		limit: 3,
		reset: new Date(1_764_460_860_000),
	}));
});

test('rethrows a limiter that fails', async () => {
	mockedDeps.readSettings.mockResolvedValueOnce({ auth_login_attempts: 3 });
	mockedDeps.rateLimiter.consume.mockRejectedValueOnce(new Error('redis down'));

	await expect(
		spendAddressMail({} as any, 'ann@example.com'),
	).rejects.toStrictEqual(new Error('redis down'));
});
