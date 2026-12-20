import { getUrl } from '@common/config';
import vendors from '@common/get-dbs-to-test';
import { USER } from '@common/variables';
import { authentication, createDirectus, memoryStorage } from '@directus/sdk';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

// The SDK keeps its stored session unless the server refuses the refresh with a
// 4xx other than 408 and 429: these pin that every refusal of a cookie-mode
// refresh is such a 4xx.
describe('SDK refresh in cookie mode', () => {
	it.each(vendors)('%s stores the refreshed access token', async (vendor) => {
		const refreshCookie = (
			await request(getUrl(vendor))
				.post('/auth/login/email')
				.send({
					email: USER.ADMIN.EMAIL,
					password: USER.ADMIN.PASSWORD,
					mode: 'cookie',
				})
		).get('Set-Cookie')![0]!.split(';')[0]!;

		const storage = memoryStorage();

		await storage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await createDirectus(getUrl(vendor), {
			globals: {
				fetch: (url, init) => {
					return fetch(url, {
						...init,
						headers: { ...init?.headers, Cookie: refreshCookie },
					});
				},
			},
		})
			.with(authentication('cookie', { storage, autoRefresh: false }))
			.refresh();

		expect(await storage.get()).toStrictEqual({
			access_token: expect.stringMatching(/^ey/),
			expires: 2160000000,
			expires_at: expect.any(Number),
		});
	});

	it.each(vendors)('%s empties the session without a cookie', async (vendor) => {
		const storage = memoryStorage();

		await storage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(
			createDirectus(getUrl(vendor))
				.with(authentication('cookie', { storage, autoRefresh: false }))
				.refresh(),
		).rejects.toStrictEqual({
			errors: [
				{
					message: 'Invalid payload. The refresh token is required'
						+ ' in either the payload or cookie.',
					extensions: {
						reason: 'The refresh token is required'
							+ ' in either the payload or cookie',
						code: 'INVALID_PAYLOAD',
					},
				},
			],
			message: 'Invalid payload. The refresh token is required'
				+ ' in either the payload or cookie.',
			response: expect.objectContaining({ status: 400 }),
		});

		expect(await storage.get()).toStrictEqual({
			access_token: null,
			refresh_token: null,
			expires: null,
			expires_at: null,
		});
	});

	it.each(vendors)('%s empties the session on an unknown cookie', async (vendor) => {
		const storage = memoryStorage();

		await storage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(
			createDirectus(getUrl(vendor), {
				globals: {
					fetch: (url, init) => {
						return fetch(url, {
							...init,
							headers: {
								...init?.headers,
								Cookie: 'directus_refresh_token=unknown-token',
							},
						});
					},
				},
			})
				.with(authentication('cookie', { storage, autoRefresh: false }))
				.refresh(),
		).rejects.toStrictEqual({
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

	// Two tabs refreshing with one cookie: the server rotates it in place, so
	// the second tab gets a 401 and empties the session both tabs share
	it.each(vendors)('%s empties the session on a rotated cookie', async (vendor) => {
		const refreshCookie = (
			await request(getUrl(vendor))
				.post('/auth/login/email')
				.send({
					email: USER.ADMIN.EMAIL,
					password: USER.ADMIN.PASSWORD,
					mode: 'cookie',
				})
		).get('Set-Cookie')![0]!.split(';')[0]!;

		await request(getUrl(vendor))
			.post('/auth/refresh')
			.set('Cookie', refreshCookie)
			.send({ mode: 'cookie' })
			.expect(200);

		const storage = memoryStorage();

		await storage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(
			createDirectus(getUrl(vendor), {
				globals: {
					fetch: (url, init) => {
						return fetch(url, {
							...init,
							headers: { ...init?.headers, Cookie: refreshCookie },
						});
					},
				},
			})
				.with(authentication('cookie', { storage, autoRefresh: false }))
				.refresh(),
		).rejects.toStrictEqual({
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

	it.each(vendors)('%s empties the session after a logout', async (vendor) => {
		const refreshCookie = (
			await request(getUrl(vendor))
				.post('/auth/login/email')
				.send({
					email: USER.ADMIN.EMAIL,
					password: USER.ADMIN.PASSWORD,
					mode: 'cookie',
				})
		).get('Set-Cookie')![0]!.split(';')[0]!;

		await request(getUrl(vendor))
			.post('/auth/logout')
			.set('Cookie', refreshCookie)
			.send({ mode: 'cookie' })
			.expect(204);

		const storage = memoryStorage();

		await storage.set({
			access_token: 'expired-access',
			refresh_token: null,
			expires: 900000,
			expires_at: 1,
		});

		await expect(
			createDirectus(getUrl(vendor), {
				globals: {
					fetch: (url, init) => {
						return fetch(url, {
							...init,
							headers: { ...init?.headers, Cookie: refreshCookie },
						});
					},
				},
			})
				.with(authentication('cookie', { storage, autoRefresh: false }))
				.refresh(),
		).rejects.toStrictEqual({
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
