import { afterEach, describe, expect, it, vi } from 'vitest';
import { authentication } from '../src/auth/composable.js';
import type { AuthenticationData } from '../src/auth/types.js';
import { memoryStorage } from '../src/auth/utils/memory-storage.js';
import { createDirectus } from '../src/client.js';

describe('refresh', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('keeps the stored session on a network error', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
			},
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh())
			.rejects
			.toStrictEqual(new TypeError('Failed to fetch'));

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps the stored session on a 502', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockResolvedValue(
				new Response('Application failed to respond', {
					status: 502,
					headers: { 'Content-Type': 'text/html' },
				}),
			) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: 'Application failed to respond',
			message: '',
			response: expect.objectContaining({ status: 502 }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps the stored session on a bodiless 502', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn().mockResolvedValue(new Response(null, { status: 502 })),
			},
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: '',
			message: '',
			response: expect.objectContaining({ status: 502 }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it.each([
		[401, 'text/plain', 'Unauthorized'],
		[403, 'text/html', '<h1>403 Forbidden</h1>'],
		[404, 'text/html', '<h1>default backend - 404</h1>'],
	])('keeps the stored session on a proxy %i page', async (
		responseStatus,
		contentType,
		responseBody,
	) => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockResolvedValue(
				new Response(responseBody, {
					status: responseStatus,
					headers: { 'Content-Type': contentType },
				}),
			) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: responseBody,
			message: '',
			response: expect.objectContaining({ status: responseStatus }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps the stored session on a 401 with an empty errors list', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockResolvedValue(
				new Response('{"errors":[]}', {
					status: 401,
					headers: { 'Content-Type': 'application/json' },
				}),
			) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: [],
			message: '',
			response: expect.objectContaining({ status: 401 }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps the stored session on a bodiless 401', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn().mockResolvedValue(new Response(null, { status: 401 })),
			},
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: '',
			message: '',
			response: expect.objectContaining({ status: 401 }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('empties the stored session on a 401', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockResolvedValue(
				new Response(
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
				),
			) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: [
				{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				},
			],
			message: 'Invalid user credentials.',
			response: expect.objectContaining({ status: 401 }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: null,
			refresh_token: null,
			expires: null,
			expires_at: null,
		});
	});

	it('keeps the stored session when the API is unreachable', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('http://127.0.0.1:1')
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh())
			.rejects
			.toThrow(new TypeError('fetch failed'));

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps the stored session when fetch rejects with a non-object', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockRejectedValue('offline') },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh())
			.rejects
			.toBe('offline');

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps the stored session when fetch rejects with null', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockRejectedValue(null) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh())
			.rejects
			.toBe(null);

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps the stored session when the error holds no fetch Response', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn().mockRejectedValue({ response: { status: 401 } }),
			},
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh())
			.rejects
			.toStrictEqual({ response: { status: 401 } });

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('getToken() returns the kept token after a refresh network error', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		const refreshFetch = vi.fn()
			.mockRejectedValue(new TypeError('Failed to fetch'));

		expect(await createDirectus('https://api.example.com', {
			globals: { fetch: refreshFetch },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.getToken())
			.toBe('expired-access');

		expect(refreshFetch).toHaveBeenCalledWith(
			'https://api.example.com/auth/refresh',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: '{"mode":"cookie"}',
			},
		);
	});

	it('getToken() refreshes again after a failed refresh', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		const directusClient = createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn()
					.mockRejectedValueOnce(new TypeError('Failed to fetch'))
					.mockResolvedValueOnce(new Response(
						JSON.stringify({
							data: {
								access_token: 'fresh-access',
								refresh_token: null,
								expires: 900000,
							},
						}),
						{
							status: 200,
							headers: { 'Content-Type': 'application/json' },
						},
					)),
			},
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }));

		await expect(directusClient.refresh())
			.rejects
			.toStrictEqual(new TypeError('Failed to fetch'));

		expect(await directusClient.getToken()).toBe('fresh-access');
	});

	it('getToken() sends no refresh after a refusal emptied the session', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		const refreshFetch = vi.fn().mockResolvedValue(new Response(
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
		));

		const directusClient = createDirectus('https://api.example.com', {
			globals: { fetch: refreshFetch },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }));

		await expect(directusClient.refresh())
			.rejects
			.toStrictEqual({
				errors: [
					{
						message: 'Invalid user credentials.',
						extensions: { code: 'INVALID_CREDENTIALS' },
					},
				],
				message: 'Invalid user credentials.',
				response: expect.objectContaining({ status: 401 }),
			});

		expect(await directusClient.getToken()).toBe(null);
		expect(refreshFetch).toHaveBeenCalledTimes(1);
	});

	it.each([500, 503])('keeps the stored session on a %i', async (
		responseStatus,
	) => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						errors: [
							{
								message: 'An unexpected error occurred.',
								extensions: { code: 'INTERNAL_SERVER_ERROR' },
							},
						],
					}),
					{
						status: responseStatus,
						headers: { 'Content-Type': 'application/json' },
					},
				),
			) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: [
				{
					message: 'An unexpected error occurred.',
					extensions: { code: 'INTERNAL_SERVER_ERROR' },
				},
			],
			message: 'An unexpected error occurred.',
			response: expect.objectContaining({ status: responseStatus }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it.each([400, 403])('empties the stored session on a %i', async (
		responseStatus,
	) => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						errors: [
							{
								message: 'Refused.',
								extensions: { code: 'REFUSED' },
							},
						],
					}),
					{
						status: responseStatus,
						headers: { 'Content-Type': 'application/json' },
					},
				),
			) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: [
				{
					message: 'Refused.',
					extensions: { code: 'REFUSED' },
				},
			],
			message: 'Refused.',
			response: expect.objectContaining({ status: responseStatus }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: null,
			refresh_token: null,
			expires: null,
			expires_at: null,
		});
	});

	it('keeps the stored session on a 429', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						errors: [
							{
								message: 'Too many requests, retry after 1s.',
								extensions: { code: 'REQUESTS_EXCEEDED' },
							},
						],
					}),
					{
						status: 429,
						headers: { 'Content-Type': 'application/json' },
					},
				),
			) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: [
				{
					message: 'Too many requests, retry after 1s.',
					extensions: { code: 'REQUESTS_EXCEEDED' },
				},
			],
			message: 'Too many requests, retry after 1s.',
			response: expect.objectContaining({ status: 429 }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps the stored session on a 408', async () => {
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockResolvedValue(
				new Response('Request Timeout', {
					status: 408,
					headers: { 'Content-Type': 'text/html' },
				}),
			) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: 'Request Timeout',
			message: '',
			response: expect.objectContaining({ status: 408 }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps a session stored meanwhile on a late 401', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		let resolveRefreshFetch: (fetchResponse: Response) => void = () => {};

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		const directusClient = createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn().mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
					resolveRefreshFetch = resolveFetch;
				})),
			},
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }));

		const lateRefresh = directusClient.refresh();

		// Another client sharing this storage stores its session meanwhile
		await authStorage.set({
			access_token: 'fresh-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});

		resolveRefreshFetch(new Response(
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
		));

		await expect(lateRefresh).rejects.toStrictEqual({
			errors: [
				{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				},
			],
			message: 'Invalid user credentials.',
			response: expect.objectContaining({ status: 401 }),
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'fresh-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});
	});

	it('keeps a session-mode session stored meanwhile on a late 401', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		let resolveRefreshFetch: (fetchResponse: Response) => void = () => {};

		// Session mode stores what the server answers: no access_token
		await authStorage.set({ expires: 900000, expires_at: 1 } as AuthenticationData);

		const directusClient = createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn().mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
					resolveRefreshFetch = resolveFetch;
				})),
			},
		})
		.with(authentication('session', { storage: authStorage, autoRefresh: false }));

		const lateRefresh = directusClient.refresh();

		// Another client sharing this storage stores its session meanwhile
		await authStorage.set({
			expires: 900000,
			expires_at: 1_900_000,
		} as AuthenticationData);

		resolveRefreshFetch(new Response(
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
		));

		await expect(lateRefresh).rejects.toStrictEqual({
			errors: [
				{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				},
			],
			message: 'Invalid user credentials.',
			response: expect.objectContaining({ status: 401 }),
		});

		expect(await authStorage.get()).toStrictEqual({
			expires: 900000,
			expires_at: 1_900_000,
		} as AuthenticationData);
	});

	it('stores a login started before a late 401', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		let resolveRefreshFetch: (fetchResponse: Response) => void = () => {};

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});

		const directusClient = createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn()
					.mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
						resolveRefreshFetch = resolveFetch;
					}))
					.mockResolvedValueOnce(new Response(
						JSON.stringify({
							data: {
								access_token: 'login-access',
								refresh_token: null,
								expires: 900000,
							},
						}),
						{
							status: 200,
							headers: { 'Content-Type': 'application/json' },
						},
					)),
			},
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }));

		const lateRefresh = directusClient.refresh();

		const adaLogin = directusClient.login({
			email: 'ada@example.com',
			password: 'secret',
		});

		resolveRefreshFetch(new Response(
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
		));

		await expect(lateRefresh).rejects.toStrictEqual({
			errors: [
				{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				},
			],
			message: 'Invalid user credentials.',
			response: expect.objectContaining({ status: 401 }),
		});

		await adaLogin;

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'login-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});
	});

	it('joins the refresh in flight: one fetch, one answer', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		const refreshFetch = vi.fn()
			.mockResolvedValueOnce(new Response(
				JSON.stringify({
					data: {
						access_token: 'fresh-access',
						refresh_token: null,
						expires: 900000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			))
			.mockResolvedValueOnce(new Response(
				JSON.stringify({
					data: {
						access_token: 'second-access',
						refresh_token: null,
						expires: 900000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			));

		const directusClient = createDirectus('https://api.example.com', {
			globals: { fetch: refreshFetch },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }));

		const firstRefresh = directusClient.refresh();
		const secondRefresh = directusClient.refresh();

		expect(await firstRefresh).toStrictEqual({
			access_token: 'fresh-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});

		expect(await secondRefresh).toStrictEqual({
			access_token: 'fresh-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});

		expect(refreshFetch).toHaveBeenCalledTimes(1);
	});

	it('sends a new fetch for a refresh() after a settled one', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		const refreshFetch = vi.fn()
			.mockResolvedValueOnce(new Response(
				JSON.stringify({
					data: {
						access_token: 'first-access',
						refresh_token: null,
						expires: 900000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			))
			.mockResolvedValueOnce(new Response(
				JSON.stringify({
					data: {
						access_token: 'second-access',
						refresh_token: null,
						expires: 900000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			));

		const directusClient = createDirectus('https://api.example.com', {
			globals: { fetch: refreshFetch },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }));

		await directusClient.refresh();
		await directusClient.refresh();

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'second-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});

		expect(refreshFetch).toHaveBeenCalledTimes(2);
	});

	it('stores the refreshed session', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		expect(await createDirectus('https://api.example.com', {
			globals: { fetch: vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						data: {
							access_token: 'fresh-access',
							refresh_token: null,
							expires: 900000,
						},
					}),
					{
						status: 200,
						headers: { 'Content-Type': 'application/json' },
					},
				),
			) },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }))
		.refresh()).toStrictEqual({
			access_token: 'fresh-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'fresh-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});
	});
});

describe('login', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('sends no timer refresh while the login fetch is in flight', async () => {
		vi.useFakeTimers({
			toFake: ['Date', 'setTimeout', 'clearTimeout'],
			now: 1_000_000,
		});

		const authStorage = memoryStorage();

		let resolveLoginFetch: (fetchResponse: Response) => void = () => {};

		let resolveTimerRefreshFetch: (fetchResponse: Response) => void = () => {};

		const authFetch = vi.fn()
			.mockResolvedValueOnce(new Response(
				JSON.stringify({
					data: {
						access_token: 'ada-access',
						refresh_token: null,
						expires: 60000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			))
			.mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
				resolveLoginFetch = resolveFetch;
			}))
			.mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
				resolveTimerRefreshFetch = resolveFetch;
			}));

		const directusClient = createDirectus('https://api.example.com', {
			globals: { fetch: authFetch },
		})
		.with(authentication('cookie', { storage: authStorage }));

		// Arms the auto-refresh timer 30s ahead
		await directusClient.refresh();

		const bobLogin = directusClient.login({
			email: 'bob@example.com',
			password: 'secret',
		});

		await vi.advanceTimersByTimeAsync(30000);

		resolveLoginFetch(new Response(
				JSON.stringify({
					data: {
						access_token: 'bob-access',
						refresh_token: null,
						expires: 900000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			));

		await bobLogin;

		resolveTimerRefreshFetch(new Response(
				JSON.stringify({
					data: {
						access_token: 'ada-late-access',
						refresh_token: null,
						expires: 900000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			));

		await vi.advanceTimersByTimeAsync(0);

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'bob-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_930_000,
		});

		expect(authFetch).toHaveBeenCalledTimes(2);
	});

	it('sends no timer refresh armed by the refresh a login waited for', async () => {
		vi.useFakeTimers({
			toFake: ['Date', 'setTimeout', 'clearTimeout'],
			now: 1_000_000,
		});

		const authStorage = memoryStorage();

		let resolveRefreshFetch: (fetchResponse: Response) => void = () => {};

		let resolveLoginFetch: (fetchResponse: Response) => void = () => {};

		let resolveTimerRefreshFetch: (fetchResponse: Response) => void = () => {};

		const authFetch = vi.fn()
			.mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
				resolveRefreshFetch = resolveFetch;
			}))
			.mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
				resolveLoginFetch = resolveFetch;
			}))
			.mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
				resolveTimerRefreshFetch = resolveFetch;
			}));

		const directusClient = createDirectus('https://api.example.com', {
			globals: { fetch: authFetch },
		})
		.with(authentication('cookie', { storage: authStorage }));

		const inFlightRefresh = directusClient.refresh();

		const bobLogin = directusClient.login({
			email: 'bob@example.com',
			password: 'secret',
		});

		// Its answer arms the auto-refresh timer 30s ahead
		resolveRefreshFetch(new Response(
				JSON.stringify({
					data: {
						access_token: 'ada-access',
						refresh_token: null,
						expires: 60000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			));

		await inFlightRefresh;
		await vi.advanceTimersByTimeAsync(30000);

		resolveLoginFetch(new Response(
				JSON.stringify({
					data: {
						access_token: 'bob-access',
						refresh_token: null,
						expires: 900000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			));

		await bobLogin;

		resolveTimerRefreshFetch(new Response(
				JSON.stringify({
					data: {
						access_token: 'ada-late-access',
						refresh_token: null,
						expires: 900000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			));

		await vi.advanceTimersByTimeAsync(0);

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'bob-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_930_000,
		});

		expect(authFetch).toHaveBeenCalledTimes(2);
	});

	it('stores the login over a refresh answered after it started', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		let resolveRefreshFetch: (fetchResponse: Response) => void = () => {};

		await authStorage.set({
			access_token: 'ada-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		const directusClient = createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn()
					.mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
						resolveRefreshFetch = resolveFetch;
					}))
					.mockResolvedValueOnce(new Response(
						JSON.stringify({
							data: {
								access_token: 'bob-access',
								refresh_token: null,
								expires: 900000,
							},
						}),
						{
							status: 200,
							headers: { 'Content-Type': 'application/json' },
						},
					)),
			},
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }));

		const inFlightRefresh = directusClient.refresh();

		const bobLogin = directusClient.login({
			email: 'bob@example.com',
			password: 'secret',
		});

		// Lets a login that does not wait for the refresh finish first
		await new Promise((resolveTimeout) => setTimeout(resolveTimeout, 0));

		resolveRefreshFetch(new Response(
			JSON.stringify({
				data: {
					access_token: 'ada-fresh-access',
					refresh_token: null,
					expires: 900000,
				},
			}),
			{
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			},
		));

		await inFlightRefresh;
		await bobLogin;

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'bob-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});
	});

	it('stores the login over two joined refreshes', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		let resolveRefreshFetch: (fetchResponse: Response) => void = () => {};

		await authStorage.set({
			access_token: 'ada-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		const authFetch = vi.fn()
			.mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
				resolveRefreshFetch = resolveFetch;
			}))
			.mockResolvedValueOnce(new Response(
				JSON.stringify({
					data: {
						access_token: 'bob-access',
						refresh_token: null,
						expires: 900000,
					},
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			));

		const directusClient = createDirectus('https://api.example.com', {
			globals: { fetch: authFetch },
		})
		.with(authentication('cookie', { storage: authStorage, autoRefresh: false }));

		const firstRefresh = directusClient.refresh();
		const tokenRead = directusClient.getToken();

		// Lets getToken() start awaiting the first refresh
		await new Promise((resolveTimeout) => setTimeout(resolveTimeout, 0));

		const secondRefresh = directusClient.refresh();

		const bobLogin = directusClient.login({
			email: 'bob@example.com',
			password: 'secret',
		});

		// Lets a login that does not wait for the refresh finish first
		await new Promise((resolveTimeout) => setTimeout(resolveTimeout, 0));

		resolveRefreshFetch(new Response(
			JSON.stringify({
				data: {
					access_token: 'ada-fresh-access',
					refresh_token: null,
					expires: 900000,
				},
			}),
			{
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			},
		));

		expect(await firstRefresh).toStrictEqual({
			access_token: 'ada-fresh-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});

		expect(await secondRefresh).toStrictEqual({
			access_token: 'ada-fresh-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});

		await tokenRead;
		await bobLogin;

		expect(await authStorage.get()).toStrictEqual({
			access_token: 'bob-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1_900_000,
		});

		expect(authFetch).toHaveBeenCalledTimes(2);
	});
});

describe('logout', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('logs out the session a refresh in flight stores', async () => {
		vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
		const authStorage = memoryStorage();

		let resolveRefreshFetch: (fetchResponse: Response) => void = () => {};

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: 'first-refresh',
			expires: 900000,
			expires_at: 1,
		});

		const authFetch = vi.fn()
			.mockReturnValueOnce(new Promise<Response>((resolveFetch) => {
				resolveRefreshFetch = resolveFetch;
			}))
			.mockResolvedValueOnce(new Response(null, { status: 204 }));

		const directusClient = createDirectus('https://api.example.com', {
			globals: { fetch: authFetch },
		})
		.with(authentication('json', { storage: authStorage, autoRefresh: false }));

		const inFlightRefresh = directusClient.refresh();
		const logout = directusClient.logout();

		resolveRefreshFetch(new Response(
			JSON.stringify({
				data: {
					access_token: 'fresh-access',
					refresh_token: 'rotated-refresh',
					expires: 900000,
				},
			}),
			{
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			},
		));

		await inFlightRefresh;
		await logout;

		expect(authFetch).toHaveBeenLastCalledWith(
			'https://api.example.com/auth/logout',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: '{"mode":"json","refresh_token":"rotated-refresh"}',
			},
		);

		expect(await authStorage.get()).toStrictEqual({
			access_token: null,
			refresh_token: null,
			expires: null,
			expires_at: null,
		});
	});
});

describe('onSessionRefused', () => {
	it('is called once with the error of a refused getToken() refresh', async () => {
		const authStorage = memoryStorage();
		const sessionRefusedCallback = vi.fn();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		const directusClient = createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn().mockResolvedValue(new Response(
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
				)),
			},
		})
		.with(authentication('cookie', {
			storage: authStorage,
			autoRefresh: false,
			onSessionRefused: sessionRefusedCallback,
		}));

		expect(await directusClient.getToken()).toBe(null);

		expect(sessionRefusedCallback).toHaveBeenCalledTimes(1);

		expect(sessionRefusedCallback).toHaveBeenCalledWith({
			errors: [
				{
					message: 'Invalid user credentials.',
					extensions: { code: 'INVALID_CREDENTIALS' },
				},
			],
			message: 'Invalid user credentials.',
			response: expect.objectContaining({ status: 401 }),
		});
	});

	it('is not called on a getToken() refresh answered 503', async () => {
		const authStorage = memoryStorage();
		const sessionRefusedCallback = vi.fn();

		await authStorage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		const directusClient = createDirectus('https://api.example.com', {
			globals: {
				fetch: vi.fn().mockResolvedValue(new Response(
					JSON.stringify({
						errors: [
							{
								message: 'Service unavailable.',
								extensions: { code: 'SERVICE_UNAVAILABLE' },
							},
						],
					}),
					{
						status: 503,
						headers: { 'Content-Type': 'application/json' },
					},
				)),
			},
		})
		.with(authentication('cookie', {
			storage: authStorage,
			autoRefresh: false,
			onSessionRefused: sessionRefusedCallback,
		}));

		expect(await directusClient.getToken()).toBe('expired-access');
		expect(sessionRefusedCallback).not.toHaveBeenCalled();
	});
});
