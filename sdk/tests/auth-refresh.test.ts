import { describe, expect, it, vi } from 'vitest';
import { authentication } from '../src/auth/composable.js';
import { memoryStorage } from '../src/auth/utils/memory-storage.js';
import { createDirectus } from '../src/client.js';

describe('refresh', () => {
	it('keeps the stored session on a network error', async () => {
		const storage = memoryStorage();

		await storage.set({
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
		.with(authentication('cookie', { storage, autoRefresh: false }))
		.refresh())
			.rejects
			.toStrictEqual(new TypeError('Failed to fetch'));

		expect(await storage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('keeps the stored session on a 502', async () => {
		const storage = memoryStorage();

		await storage.set({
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
		.with(authentication('cookie', { storage, autoRefresh: false }))
		.refresh()).rejects.toStrictEqual({
			errors: 'Application failed to respond',
			message: '',
			response: expect.objectContaining({ status: 502 }),
		});

		expect(await storage.get()).toStrictEqual({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});
	});

	it('empties the stored session on a 401', async () => {
		const storage = memoryStorage();

		await storage.set({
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
		.with(authentication('cookie', { storage, autoRefresh: false }))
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

		expect(await storage.get()).toStrictEqual({
			access_token: null,
			refresh_token: null,
			expires: null,
			expires_at: null,
		});
	});
});
