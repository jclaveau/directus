import { useAppStore } from '@directus/stores';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@/router', () => ({ router: { push: vi.fn() } }));

vi.mock('@/hydrate', () => ({ hydrate: vi.fn(), dehydrate: vi.fn() }));

vi.mock('@/api', () => ({ requestQueue: {}, resumeQueue: vi.fn() }));

vi.mock('@/stores/server', () => ({ useServerStore: vi.fn() }));

beforeEach(() => {
	setActivePinia(createTestingPinia({ createSpy: vi.fn }));
});

afterEach(() => {
	vi.unstubAllGlobals();
	// The vi.mock() factories' fns outlive vi.resetModules(): clear their calls
	vi.clearAllMocks();
	vi.restoreAllMocks();
	vi.resetModules();
});

it('logs out on a refused getToken() refresh', async () => {
	vi.stubGlobal('fetch', vi.fn()
		.mockResolvedValueOnce(new Response(
			JSON.stringify({ data: { expires: 0 } }),
			{
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			},
		))
		.mockResolvedValueOnce(new Response(
			JSON.stringify({
				errors: [
					{
						message: 'Invalid user credentials.',
						extensions: { code: 'INVALID_CREDENTIALS' },
					},
				],
			}),
			{
				status: 401,
				headers: { 'Content-Type': 'application/json' },
			},
		)));

	const { sdk } = await import('@/sdk');
	const { router } = await import('@/router');
	const appStore = useAppStore();
	appStore.authenticated = true;
	// Stores a session that expires at once, so getToken() refreshes it
	await sdk.login({ email: 'ada@example.com', password: 'secret' });

	expect(await sdk.getToken()).toBe(null);

	await vi.waitFor(() => {
		expect(router.push).toHaveBeenCalledWith({
			path: '/login',
			query: { reason: 'SESSION_EXPIRED' },
		});
	});

	expect(appStore.authenticated).toBe(false);
});

it('logs out once on a refused refresh() from auth.ts', async () => {
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
		JSON.stringify({
			errors: [
				{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				},
			],
		}),
		{
			status: 401,
			headers: { 'Content-Type': 'application/json' },
		},
	)));

	const { router } = await import('@/router');
	const { refresh } = await import('@/auth');
	const appStore = useAppStore();
	appStore.authenticated = true;

	await refresh();

	await vi.waitFor(() => {
		expect(router.push).toHaveBeenCalledWith({
			path: '/login',
			query: { reason: 'SESSION_EXPIRED' },
		});
	});

	// Lets a second logout, if any, reach router.push
	await new Promise((resolveTimeout) => setTimeout(resolveTimeout, 0));

	expect(router.push).toHaveBeenCalledTimes(1);
});
