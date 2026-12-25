import { useAppStore } from '@directus/stores';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sdk', () => {
	return {
		sdk: {
			refresh: vi.fn(),
			request: vi.fn(),
			logout: vi.fn(),
			stopRefreshing: vi.fn(),
		},
	};
});

vi.mock('@/router', () => ({ router: { push: vi.fn() } }));

vi.mock('@/hydrate', () => ({ hydrate: vi.fn(), dehydrate: vi.fn() }));

vi.mock('@/api', () => ({ resumeQueue: vi.fn() }));

vi.mock('@/stores/server', () => ({ useServerStore: vi.fn() }));

beforeEach(() => {
	setActivePinia(createTestingPinia({ createSpy: vi.fn }));
});

afterEach(() => {
	vi.useRealTimers();
	// The vi.mock() factories' fns outlive vi.resetModules(): clear their calls
	vi.clearAllMocks();
	vi.restoreAllMocks();
	// Fresh mocks and a fresh firstRefresh in auth.ts for every test
	vi.resetModules();
});

describe('refresh', () => {
	it.each([
		['a network error', new TypeError('Failed to fetch')],
		[
			'a 502 proxy page',
			{
				errors: 'Application failed to respond',
				message: '',
				response: new Response('Application failed to respond', { status: 502 }),
			},
		],
		[
			'a 503',
			{
				errors: [
					{
						message: 'Service unavailable.',
						extensions: { code: 'SERVICE_UNAVAILABLE' },
					},
				],
				message: 'Service unavailable.',
				response: new Response(null, { status: 503 }),
			},
		],
		[
			'a 429',
			{
				errors: [
					{
						message: 'Too many requests, retry after 1s.',
						extensions: { code: 'REQUESTS_EXCEEDED' },
					},
				],
				message: 'Too many requests, retry after 1s.',
				response: new Response(null, { status: 429 }),
			},
		],
	])('keeps the user logged in on %s', async (_failureLabel, refreshError) => {
		const { sdk } = await import('@/sdk');
		const { router } = await import('@/router');
		const { refresh } = await import('./auth');
		const appStore = useAppStore();
		appStore.authenticated = true;
		vi.mocked(sdk.refresh).mockRejectedValue(refreshError);

		await refresh();

		expect(appStore.authenticated).toBe(true);
		expect(router.push).not.toHaveBeenCalled();
	});

	it('leaves a refused refresh to the SDK onSessionRefused', async () => {
		const { sdk } = await import('@/sdk');
		const { router } = await import('@/router');
		const { refresh } = await import('./auth');
		const appStore = useAppStore();
		appStore.authenticated = true;

		vi.mocked(sdk.refresh).mockRejectedValue({
			errors: [
				{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				},
			],
			message: 'Invalid user credentials.',
			response: new Response(null, { status: 401 }),
		});

		await refresh();

		expect(appStore.authenticated).toBe(true);
		expect(router.push).not.toHaveBeenCalled();
	});

	it('keeps the user logged in when the error holds no fetch Response', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const { sdk } = await import('@/sdk');
		const { router } = await import('@/router');
		const { refresh } = await import('./auth');
		const appStore = useAppStore();
		appStore.authenticated = true;
		appStore.accessTokenExpiry = 1_900_000;

		vi.mocked(sdk.request).mockRejectedValue({
			errors: [
				{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				},
			],
			message: 'Invalid user credentials.',
			response: { status: 401 },
		});

		await refresh();

		expect(appStore.authenticated).toBe(true);
		expect(router.push).not.toHaveBeenCalled();
	});

	it('logs out on a refusal of the session check', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const { sdk } = await import('@/sdk');
		const { router } = await import('@/router');
		const { refresh } = await import('./auth');
		const appStore = useAppStore();
		appStore.authenticated = true;
		appStore.accessTokenExpiry = 1_900_000;

		vi.mocked(sdk.request).mockRejectedValue({
			errors: [
				{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				},
			],
			message: 'Invalid user credentials.',
			response: new Response(null, { status: 401 }),
		});

		await refresh();

		expect(appStore.authenticated).toBe(false);

		expect(router.push).toHaveBeenCalledWith({
			path: '/login',
			query: { reason: 'SESSION_EXPIRED' },
		});
	});
});

describe('logoutRefusedSession', () => {
	it('logs out a logged-in user to /login?reason=SESSION_EXPIRED', async () => {
		const { router } = await import('@/router');
		const { logoutRefusedSession } = await import('./auth');
		const appStore = useAppStore();
		appStore.authenticated = true;

		await logoutRefusedSession();

		expect(appStore.authenticated).toBe(false);

		expect(router.push).toHaveBeenCalledWith({
			path: '/login',
			query: { reason: 'SESSION_EXPIRED' },
		});
	});

	it('does nothing when no user is logged in', async () => {
		const { sdk } = await import('@/sdk');
		const { router } = await import('@/router');
		const { logoutRefusedSession } = await import('./auth');
		const appStore = useAppStore();
		appStore.authenticated = false;

		await logoutRefusedSession();

		expect(sdk.stopRefreshing).not.toHaveBeenCalled();
		expect(router.push).not.toHaveBeenCalled();
	});
});
