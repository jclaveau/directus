import { HitRateLimitError } from '@directus/errors';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// The module reads the env at its load, so each test sets it then imports it
const {
	mockEnv,
	mockConsume,
	mockCreateRateLimiter,
	mockLoggerError,
} = vi.hoisted(() => {
	const mockConsume = vi.fn();

	return {
		mockEnv: {} as Record<string, unknown>,
		mockConsume,
		mockCreateRateLimiter: vi.fn(() => ({ consume: mockConsume })),
		mockLoggerError: vi.fn(),
	};
});

vi.mock('@directus/env', () => ({ useEnv: () => mockEnv }));

vi.mock('../logger/index.js', () => {
	return { useLogger: () => ({ error: mockLoggerError }) };
});

vi.mock('../rate-limiter.js', () => {
	return { createRateLimiter: mockCreateRateLimiter };
});

vi.mock('../utils/get-ip-from-req.js', () => {
	return { getIPFromReq: () => '203.0.113.7' };
});

beforeEach(() => {
	vi.resetModules();
	// A test failing before its consume would leave its once value to the next
	mockConsume.mockReset();
	vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });

	// process.exit returns never: the stub returns so the test goes on.
	vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);

	for (const envVarName of Object.keys(mockEnv)) {
		delete mockEnv[envVarName];
	}
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

describe('the auth rate limiter at boot', () => {
	test('refuses a RATE_LIMITER_AUTH_POINTS that is not a count', async () => {
		Object.assign(mockEnv, {
			RATE_LIMITER_AUTH_ENABLED: true,
			RATE_LIMITER_AUTH_POINTS: -1,
			RATE_LIMITER_AUTH_DURATION: 60,
		});

		await import('./rate-limiter-auth.js');

		expect(mockLoggerError).toHaveBeenCalledExactlyOnceWith(
			'"RATE_LIMITER_AUTH_POINTS" Environment Variable is "-1", which is not'
				+ ' a whole number of 0 or more.',
		);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('refuses a RATE_LIMITER_AUTH_DURATION that is not a count', async () => {
		Object.assign(mockEnv, {
			RATE_LIMITER_AUTH_ENABLED: true,
			RATE_LIMITER_AUTH_POINTS: 25,
			RATE_LIMITER_AUTH_DURATION: 1.5,
		});

		await import('./rate-limiter-auth.js');

		expect(mockLoggerError).toHaveBeenCalledExactlyOnceWith(
			'"RATE_LIMITER_AUTH_DURATION" Environment Variable is "1.5", which is'
				+ ' not a whole number of 0 or more.',
		);

		expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
	});

	test('reads no variable of a disabled limiter', async () => {
		Object.assign(mockEnv, {
			RATE_LIMITER_AUTH_ENABLED: false,
			RATE_LIMITER_AUTH_POINTS: -1,
		});

		const { default: checkAuthRateLimit } = await import(
			'./rate-limiter-auth.js'
		);

		const next = vi.fn();

		await checkAuthRateLimit({} as any, {} as any, next);

		expect(process.exit).not.toHaveBeenCalled();
		expect(mockCreateRateLimiter).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledExactlyOnceWith();
	});
});

describe('the auth rate limiter on a request', () => {
	beforeEach(() => {
		Object.assign(mockEnv, {
			RATE_LIMITER_AUTH_ENABLED: true,
			RATE_LIMITER_AUTH_POINTS: 25,
			RATE_LIMITER_AUTH_DURATION: 60,
		});
	});

	test('spends one point of the RATE_LIMITER_AUTH budget per IP', async () => {
		mockConsume.mockResolvedValueOnce({});

		const { default: checkAuthRateLimit } = await import(
			'./rate-limiter-auth.js'
		);

		const next = vi.fn();

		await checkAuthRateLimit({} as any, {} as any, next);

		expect(mockCreateRateLimiter).toHaveBeenCalledExactlyOnceWith(
			'RATE_LIMITER_AUTH',
		);

		expect(mockConsume).toHaveBeenCalledExactlyOnceWith('203.0.113.7', 1);
		expect(next).toHaveBeenCalledExactlyOnceWith();
	});

	test('answers 429 with its Retry-After past the budget', async () => {
		mockConsume.mockRejectedValueOnce({ msBeforeNext: 45_000 });

		const { default: checkAuthRateLimit } = await import(
			'./rate-limiter-auth.js'
		);

		const responseSet = vi.fn();
		const next = vi.fn();

		await checkAuthRateLimit({} as any, { set: responseSet } as any, next);

		expect(responseSet).toHaveBeenCalledExactlyOnceWith('Retry-After', '45');

		expect(next).toHaveBeenCalledExactlyOnceWith(new HitRateLimitError({
			limit: 25,
			reset: new Date(1_045_000),
		}));
	});

	test('passes on an error of the limiter itself', async () => {
		mockConsume.mockRejectedValueOnce(new Error('store unreachable'));

		const { default: checkAuthRateLimit } = await import(
			'./rate-limiter-auth.js'
		);

		const next = vi.fn();

		await checkAuthRateLimit({} as any, {} as any, next);

		expect(next).toHaveBeenCalledExactlyOnceWith(
			new Error('store unreachable'),
		);
	});
});

// Ruling 66 A: a callback is where the provider sends the browser back, so past
// the budget it lands on the login page, as for the callback's other failures.
describe('the auth rate limiter on a callback', () => {
	beforeEach(() => {
		Object.assign(mockEnv, {
			PUBLIC_URL: 'http://localhost:8055',
			USER_LOGIN_URL: 'https://front.example.com/login',
			RATE_LIMITER_AUTH_ENABLED: true,
			RATE_LIMITER_AUTH_POINTS: 25,
			RATE_LIMITER_AUTH_DURATION: 60,
		});
	});

	test('spends one point of the same budget', async () => {
		mockConsume.mockResolvedValueOnce({});

		const { checkCallbackRateLimit } = await import('./rate-limiter-auth.js');

		const next = vi.fn();

		await checkCallbackRateLimit({} as any, {} as any, next);

		expect(mockCreateRateLimiter).toHaveBeenCalledExactlyOnceWith(
			'RATE_LIMITER_AUTH',
		);

		expect(mockConsume).toHaveBeenCalledExactlyOnceWith('203.0.113.7', 1);
		expect(next).toHaveBeenCalledExactlyOnceWith();
	});

	test('redirects to the login page past the budget', async () => {
		mockConsume.mockRejectedValueOnce({ msBeforeNext: 45_000 });

		const { checkCallbackRateLimit } = await import('./rate-limiter-auth.js');

		const responseSet = vi.fn();
		const responseRedirect = vi.fn();
		const next = vi.fn();

		await checkCallbackRateLimit(
			{} as any,
			{ set: responseSet, redirect: responseRedirect } as any,
			next,
		);

		expect(responseSet).toHaveBeenCalledExactlyOnceWith('Retry-After', '45');

		expect(responseRedirect).toHaveBeenCalledExactlyOnceWith(
			'https://front.example.com/login?reason=REQUESTS_EXCEEDED',
		);

		expect(next).not.toHaveBeenCalled();
	});

	test('passes on an error of the limiter itself', async () => {
		mockConsume.mockRejectedValueOnce(new Error('store unreachable'));

		const { checkCallbackRateLimit } = await import('./rate-limiter-auth.js');

		const next = vi.fn();

		await checkCallbackRateLimit({} as any, {} as any, next);

		expect(next).toHaveBeenCalledExactlyOnceWith(
			new Error('store unreachable'),
		);
	});

	test('lets every callback through when the limiter is disabled', async () => {
		mockEnv['RATE_LIMITER_AUTH_ENABLED'] = false;

		const { checkCallbackRateLimit } = await import('./rate-limiter-auth.js');

		const next = vi.fn();

		await checkCallbackRateLimit({} as any, {} as any, next);

		expect(mockCreateRateLimiter).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledExactlyOnceWith();
	});
});
