import cookieParser from 'cookie-parser';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import { expect, test, vi } from 'vitest';
import { toFlowCookieName } from './utils/sso-purpose.js';

vi.hoisted(() => {
	Object.assign(process.env, {
		CACHE_ENABLED: 'true',
		CACHE_STORE: 'memory',
		CACHE_AUTO_PURGE: 'true',
		CACHE_STATUS_HEADER: 'x-cache-status',
		DB_CLIENT: 'pg',
		PUBLIC_URL: 'http://localhost:8055',
		SECRET: 'secret',
	});
});

vi.mock('../database/index.js', () => {
	return { default: vi.fn(() => ({})), getDatabaseClient: () => 'postgres' };
});

vi.mock(
	'../permissions/modules/fetch-policies-ip-access/fetch-policies-ip-access.js',
	() => ({ fetchPoliciesIpAccess: async () => [] }),
);

vi.mock('../utils/permissions-cachable.js', () => {
	return { permissionsCachable: async () => true };
});

vi.mock('../auth.js', () => {
	return {
		getAuthProvider: () => {
			return {
				getIdentity: async (payload: { code: string }) => {
					return { id: `identity-of-${payload.code}` };
				},
			};
		},
	};
});

vi.mock('../services/authentication.js', () => {
	return {
		AuthenticationService: class {
			async login(_providerName: string, payload: { code: string }) {
				return {
					accessToken: `access-of-${payload.code}`,
					refreshToken: `refresh-of-${payload.code}`,
					expires: 900000,
				};
			}
		},
	};
});

// The key of a cached answer holds no `code`, nor the flow's cookie
test('a register callback never answers the tokens of another one', async () => {
	// The services index loads app.ts, whose controllers import `respond` back
	await import('../app.js');
	const { default: cache } = await import('../middleware/cache.js');

	const { default: sanitizeQuery } = await import(
		'../middleware/sanitize-query.js'
	);

	const { createSsoAuthRouter } = await import('./sso-auth-router.js');

	const app = express();

	app.use(cookieParser());

	// as any: the stubs carry only what the middlewares read
	app.use((req: any, _res, next) => {
		req.accountability = {
			user: null,
			role: null,
			roles: [],
			admin: false,
			app: false,
			ip: null,
		};

		req.schema = { collections: {}, relations: [] };
		req.collection = 'directus_users';
		next();
	});

	app.use(sanitizeQuery);
	app.use(cache);

	app.use(
		'/users/register/github',
		createSsoAuthRouter('github', 'oauth2', 'register'),
	);

	const server = app.listen(0);
	const { port } = server.address() as AddressInfo;

	const requestCallback = async (code: string) => {
		const flowCookie = jwt.sign(
			{
				purpose: 'register',
				provider: 'github',
				verifier: 'verifier',
				prompt: false,
			},
			'secret',
			{ issuer: 'directus' },
		);

		const response = await fetch(
			`http://127.0.0.1:${port}/users/register/github/callback`
				+ `?code=${code}&state=${code}`,
			{
				headers: {
					cookie: `${toFlowCookieName('oauth2', 'github', 'register')}`
						+ `=${flowCookie}`,
				},
			},
		);

		return {
			status: response.status,
			cacheStatus: response.headers.get('x-cache-status'),
			body: await response.json(),
		};
	};

	try {
		expect([
			await requestCallback('ada'),
			await requestCallback('eve'),
		]).toStrictEqual([
			{
				status: 200,
				cacheStatus: 'MISS',
				body: {
					data: {
						access_token: 'access-of-ada',
						refresh_token: 'refresh-of-ada',
						expires: 900000,
					},
				},
			},
			{
				status: 200,
				cacheStatus: 'MISS',
				body: {
					data: {
						access_token: 'access-of-eve',
						refresh_token: 'refresh-of-eve',
						expires: 900000,
					},
				},
			},
		]);
	}
	finally {
		server.close();
	}
}, 60_000);
