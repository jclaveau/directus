import { HitRateLimitError } from '@directus/errors';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// The module reads the env at its load, so each test sets it then imports it
const {
	mockEnv,
	mockConsume,
	mockCreateRateLimiter,
} = vi.hoisted(() => {
	const mockConsume = vi.fn();

	return {
		mockEnv: {} as Record<string, unknown>,
		mockConsume,
		mockCreateRateLimiter: vi.fn(() => ({ consume: mockConsume })),
	};
});

vi.mock('@directus/env', () => ({ useEnv: () => mockEnv }));

vi.mock('../rate-limiter.js', () => {
	return { createRateLimiter: mockCreateRateLimiter };
});

vi.mock('../utils/get-ip-from-req.js', () => {
	return { getIPFromReq: () => '203.0.113.7' };
});

beforeEach(() => {
	vi.resetModules();
	// A test that fails before its consume would leave its answer to the next
	mockConsume.mockReset();
	vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });

	for (const envVarName of Object.keys(mockEnv)) {
		delete mockEnv[envVarName];
	}
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

// Point 64 A: a SAML register spends this budget from its ACS, which is no
// route of its own to mount the middleware on
describe('spendRegistrationBudget', () => {
	test('spends nothing when the limiter is disabled', async () => {
		Object.assign(mockEnv, { RATE_LIMITER_REGISTRATION_ENABLED: false });

		const { spendRegistrationBudget } = await import(
			'./rate-limiter-registration.js'
		);

		await expect(spendRegistrationBudget({} as any, {} as any))
			.resolves
			.toBeUndefined();

		expect(mockCreateRateLimiter).not.toHaveBeenCalled();
	});

	test('spends one point of the RATE_LIMITER_REGISTRATION budget', async () => {
		Object.assign(mockEnv, {
			RATE_LIMITER_REGISTRATION_ENABLED: true,
			RATE_LIMITER_REGISTRATION_POINTS: 1,
			RATE_LIMITER_REGISTRATION_DURATION: 60,
		});

		mockConsume.mockResolvedValueOnce({});

		const { spendRegistrationBudget } = await import(
			'./rate-limiter-registration.js'
		);

		await expect(spendRegistrationBudget({} as any, {} as any))
			.resolves
			.toBeUndefined();

		expect(mockCreateRateLimiter).toHaveBeenCalledExactlyOnceWith(
			'RATE_LIMITER_REGISTRATION',
		);

		expect(mockConsume).toHaveBeenCalledExactlyOnceWith('203.0.113.7', 1);
	});

	test('refuses with its Retry-After past the budget', async () => {
		Object.assign(mockEnv, {
			RATE_LIMITER_REGISTRATION_ENABLED: true,
			RATE_LIMITER_REGISTRATION_POINTS: 1,
			RATE_LIMITER_REGISTRATION_DURATION: 60,
		});

		mockConsume.mockRejectedValueOnce({ msBeforeNext: 45_000 });

		const { spendRegistrationBudget } = await import(
			'./rate-limiter-registration.js'
		);

		const responseSet = vi.fn();

		// toEqual: the module's error class comes from its own import, once
		// vi.resetModules reloads it
		await expect(
			spendRegistrationBudget({} as any, { set: responseSet } as any),
		).rejects.toEqual(new HitRateLimitError({
			limit: 1,
			reset: new Date(1_045_000),
		}));

		expect(responseSet).toHaveBeenCalledExactlyOnceWith('Retry-After', '45');
	});

	test('passes on an error of the limiter itself', async () => {
		Object.assign(mockEnv, {
			RATE_LIMITER_REGISTRATION_ENABLED: true,
			RATE_LIMITER_REGISTRATION_POINTS: 1,
			RATE_LIMITER_REGISTRATION_DURATION: 60,
		});

		mockConsume.mockRejectedValueOnce(new Error('store unreachable'));

		const { spendRegistrationBudget } = await import(
			'./rate-limiter-registration.js'
		);

		await expect(spendRegistrationBudget({} as any, {} as any))
			.rejects
			.toStrictEqual(new Error('store unreachable'));
	});

	test('the middleware answers 429 through it', async () => {
		Object.assign(mockEnv, {
			RATE_LIMITER_REGISTRATION_ENABLED: true,
			RATE_LIMITER_REGISTRATION_POINTS: 1,
			RATE_LIMITER_REGISTRATION_DURATION: 60,
		});

		mockConsume.mockRejectedValueOnce({ msBeforeNext: 45_000 });

		const { default: checkRegistrationRateLimit } = await import(
			'./rate-limiter-registration.js'
		);

		const next = vi.fn();

		await checkRegistrationRateLimit(
			{} as any,
			{ set: vi.fn() } as any,
			next,
		);

		expect(next).toHaveBeenCalledExactlyOnceWith(new HitRateLimitError({
			limit: 1,
			reset: new Date(1_045_000),
		}));
	});
});

// Ruling 68 A: the sso register callback and the SAML ACS are where the
// browser lands, so past the budget they redirect to the login page, as a
// callback past the auth budget does (66 A); the API routes keep their 429
describe('spendRegistrationBudgetOrRedirect', () => {
	beforeEach(() => {
		Object.assign(mockEnv, {
			PUBLIC_URL: 'http://localhost:8055',
			USER_LOGIN_URL: 'https://front.example.com/login',
			RATE_LIMITER_REGISTRATION_ENABLED: true,
			RATE_LIMITER_REGISTRATION_POINTS: 1,
			RATE_LIMITER_REGISTRATION_DURATION: 60,
		});
	});

	test('spends one point and redirects nowhere within the budget', async () => {
		mockConsume.mockResolvedValueOnce({});

		const { spendRegistrationBudgetOrRedirect } = await import(
			'./rate-limiter-registration.js'
		);

		const responseRedirect = vi.fn();

		await expect(spendRegistrationBudgetOrRedirect(
			{} as any,
			{ redirect: responseRedirect } as any,
		)).resolves.toBe(false);

		expect(mockConsume).toHaveBeenCalledExactlyOnceWith('203.0.113.7', 1);
		expect(responseRedirect).not.toHaveBeenCalled();
	});

	test('redirects to the login page past the budget', async () => {
		mockConsume.mockRejectedValueOnce({ msBeforeNext: 45_000 });

		const { spendRegistrationBudgetOrRedirect } = await import(
			'./rate-limiter-registration.js'
		);

		const responseSet = vi.fn();
		const responseRedirect = vi.fn();

		await expect(spendRegistrationBudgetOrRedirect(
			{} as any,
			{ set: responseSet, redirect: responseRedirect } as any,
		)).resolves.toBe(true);

		expect(responseSet).toHaveBeenCalledExactlyOnceWith('Retry-After', '45');

		expect(responseRedirect).toHaveBeenCalledExactlyOnceWith(
			'https://front.example.com/login?reason=REQUESTS_EXCEEDED',
		);
	});

	test('passes on an error of the limiter itself', async () => {
		mockConsume.mockRejectedValueOnce(new Error('store unreachable'));

		const { spendRegistrationBudgetOrRedirect } = await import(
			'./rate-limiter-registration.js'
		);

		await expect(spendRegistrationBudgetOrRedirect({} as any, {} as any))
			.rejects
			.toStrictEqual(new Error('store unreachable'));
	});

	test('the callback middleware redirects past the budget', async () => {
		mockConsume.mockRejectedValueOnce({ msBeforeNext: 45_000 });

		const { checkRegistrationCallbackLimit } = await import(
			'./rate-limiter-registration.js'
		);

		const responseRedirect = vi.fn();
		const next = vi.fn();

		await checkRegistrationCallbackLimit(
			{} as any,
			{ set: vi.fn(), redirect: responseRedirect } as any,
			next,
		);

		expect(responseRedirect).toHaveBeenCalledExactlyOnceWith(
			'https://front.example.com/login?reason=REQUESTS_EXCEEDED',
		);

		expect(next).not.toHaveBeenCalled();
	});

	test('the callback middleware passes a callback within the budget', async () => {
		mockConsume.mockResolvedValueOnce({});

		const { checkRegistrationCallbackLimit } = await import(
			'./rate-limiter-registration.js'
		);

		const next = vi.fn();

		await checkRegistrationCallbackLimit({} as any, {} as any, next);

		expect(next).toHaveBeenCalledExactlyOnceWith();
	});
});
