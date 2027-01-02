import { InvalidCredentialsError, InvalidPayloadError } from '@directus/errors';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createLdapProtocol } from './ldap-protocol.js';
import { fakeContext, mockedDeps } from './test-context.js';

beforeEach(() => {
	vi.mocked(fakeContext.auth.createDefaultAccountability).mockImplementation(
		() => {
			return { user: null } as any;
		},
	);
});

afterEach(() => {
	vi.resetAllMocks();
});

describe('createRouter', () => {
	test('mounts no reauthenticate router: the password route proves', () => {
		expect(createLdapProtocol(fakeContext)
			.createRouter('ldap', 'reauthenticate')).toBe(undefined);
	});

	test('refuses a body without password', async () => {
		const ldapRouter = createLdapProtocol(fakeContext)
			.createRouter('ldap', 'login')!;

		await expect(ldapRouter.stack[0]!.route!.stack[1]!.handle(
			{
				get: () => undefined,
				body: { identifier: 'jdoe' },
				schema: {},
			} as any,
			{ locals: {} } as any,
			vi.fn(),
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: '"password" is required',
		}));

		expect(mockedDeps.login).not.toHaveBeenCalled();
	});

	test('spends the auth budget before it checks a password (5 A)', () => {
		expect(createLdapProtocol(fakeContext)
			.createRouter('ldap', 'login')!
			.stack[0]!.route!.stack[0]!.handle)
			.toBe(fakeContext.auth.checkAuthRateLimit);
	});

	test('answers through the respond handler', () => {
		const ldapRouter = createLdapProtocol(fakeContext)
			.createRouter('ldap', 'login')!;

		expect(ldapRouter.stack[0]!.route!.stack[2]!.handle)
			.toBe(fakeContext.auth.respond);
	});

	test('answers both tokens in json mode by default', async () => {
		const ldapRouter = createLdapProtocol(fakeContext)
			.createRouter('ldap', 'login')!;

		const nextHandler = vi.fn();

		const httpResponse = {
			locals: {} as Record<string, unknown>,
			cookie: vi.fn(),
		};

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[1]!.handle(
			{
				get: () => undefined,
				body: { identifier: 'jdoe', password: 'pw', otp: '123456' },
				schema: { collections: {} },
			} as any,
			httpResponse as any,
			nextHandler,
		);

		expect(mockedDeps.login).toHaveBeenCalledWith(
			'ldap',
			{ identifier: 'jdoe', password: 'pw', otp: '123456' },
			{ session: false, otp: '123456', purpose: 'login' },
		);

		expect(httpResponse.locals).toEqual({
			payload: {
				data: {
					access_token: 'access-1',
					expires: 900000,
					refresh_token: 'refresh-1',
				},
			},
		});

		expect(httpResponse.cookie).not.toHaveBeenCalled();
		expect(nextHandler).toHaveBeenCalledWith();
	});

	test('passes the client ip, user agent and origin as accountability', async () => {
		const ldapRouter = createLdapProtocol(fakeContext)
			.createRouter('ldap', 'login')!;

		const httpRequest = {
			get: (headerName: string) => {
				const requestHeaders: Record<string, string> = {
					'user-agent': 'curl/8.0',
					'origin': 'https://app.example',
				};

				return requestHeaders[headerName];
			},
			body: { identifier: 'jdoe', password: 'pw' },
			schema: { collections: {} },
		};

		vi.mocked(fakeContext.auth.getIPFromReq).mockReturnValueOnce('10.0.0.1');

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[1]!.handle(
			httpRequest as any,
			{ locals: {}, cookie: vi.fn() } as any,
			vi.fn(),
		);

		expect(fakeContext.auth.getIPFromReq).toHaveBeenCalledWith(httpRequest);

		expect(fakeContext.auth.createDefaultAccountability)
			.toHaveBeenCalledWith({ ip: '10.0.0.1' });

		expect(fakeContext.services.AuthenticationService).toHaveBeenCalledWith({
			accountability: {
				user: null,
				userAgent: 'curl/8.0',
				origin: 'https://app.example',
			},
			schema: { collections: {} },
		});
	});

	test('sets the refresh cookie in cookie mode', async () => {
		const ldapRouter = createLdapProtocol(fakeContext)
			.createRouter('ldap', 'login')!;

		const httpResponse = {
			locals: {} as Record<string, unknown>,
			cookie: vi.fn(),
		};

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[1]!.handle(
			{
				get: () => undefined,
				body: { identifier: 'jdoe', password: 'pw', mode: 'cookie' },
				schema: {},
			} as any,
			httpResponse as any,
			vi.fn(),
		);

		expect(httpResponse.cookie).toHaveBeenCalledWith(
			'directus_refresh_token',
			'refresh-1',
			{ httpOnly: true, path: '/' },
		);

		expect(httpResponse.locals).toEqual({
			payload: { data: { access_token: 'access-1', expires: 900000 } },
		});
	});

	test('sets the session cookie in session mode', async () => {
		const ldapRouter = createLdapProtocol(fakeContext)
			.createRouter('ldap', 'login')!;

		const httpResponse = {
			locals: {} as Record<string, unknown>,
			cookie: vi.fn(),
		};

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[1]!.handle(
			{
				get: () => undefined,
				body: { identifier: 'jdoe', password: 'pw', mode: 'session' },
				schema: {},
			} as any,
			httpResponse as any,
			vi.fn(),
		);

		expect(mockedDeps.login).toHaveBeenCalledWith(
			'ldap',
			{ identifier: 'jdoe', password: 'pw', mode: 'session' },
			{ session: true, otp: undefined, purpose: 'login' },
		);

		expect(httpResponse.cookie).toHaveBeenCalledWith(
			'directus_session_token',
			'access-1',
			{ httpOnly: true, sameSite: 'lax' },
		);

		expect(httpResponse.locals).toEqual({
			payload: { data: { access_token: 'access-1', expires: 900000 } },
		});
	});

	test('a link router adds the identity and opens no session', async () => {
		const ldapRouter = createLdapProtocol(fakeContext)
			.createRouter('ldap', 'link')!;

		const nextHandler = vi.fn();

		const httpResponse = {
			locals: {} as Record<string, unknown>,
			cookie: vi.fn(),
		};

		const httpRequest = {
			get: () => undefined,
			body: { identifier: 'jdoe', password: 'pw' },
			schema: {},
		};

		const getIdentity = vi.fn().mockResolvedValueOnce({ id: 'identity-2' });

		vi.mocked(fakeContext.auth.getAuthProvider)
			.mockReturnValueOnce({ getIdentity } as any);

		vi.mocked(fakeContext.auth.readProvenLinkUser)
			.mockResolvedValueOnce('session-user');

		vi.mocked(fakeContext.auth.createDefaultAccountability)
			.mockReturnValueOnce({ user: null, ip: '203.0.113.7' } as any);

		await ldapRouter.stack[0]!.route!.stack[1]!.handle(
			httpRequest as any,
			httpResponse as any,
			nextHandler,
		);

		expect(fakeContext.auth.getAuthProvider).toHaveBeenCalledWith('ldap');

		expect(fakeContext.auth.readProvenLinkUser)
			.toHaveBeenCalledWith(httpRequest);

		expect(getIdentity).toHaveBeenCalledWith(
			{ identifier: 'jdoe', password: 'pw' },
			{ purpose: 'link', accountUserId: 'session-user', ip: '203.0.113.7' },
		);

		expect(httpResponse.locals).toEqual({
			payload: { data: { id: 'identity-2' } },
		});

		expect(mockedDeps.login).not.toHaveBeenCalled();
		expect(httpResponse.cookie).not.toHaveBeenCalled();
		expect(fakeContext.auth.stall).not.toHaveBeenCalled();
		expect(nextHandler).toHaveBeenCalledWith();
	});

	test('a refused link stalls like a refused login (point 1 A)', async () => {
		const ldapRouter = createLdapProtocol(fakeContext)
			.createRouter('ldap', 'link')!;

		const nextHandler = vi.fn();
		const httpResponse = { locals: {} as Record<string, unknown> };

		const getIdentity = vi.fn()
			.mockRejectedValueOnce(new InvalidCredentialsError());

		vi.mocked(fakeContext.auth.getAuthProvider)
			.mockReturnValueOnce({ getIdentity } as any);

		await expect(ldapRouter.stack[0]!.route!.stack[1]!.handle(
			{
				get: () => undefined,
				body: { identifier: 'jdoe', password: 'wrong' },
				schema: {},
			} as any,
			httpResponse as any,
			nextHandler,
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(fakeContext.auth.stall).toHaveBeenCalledWith(
			500,
			expect.any(Number),
		);

		expect(httpResponse.locals).toEqual({});
		expect(nextHandler).not.toHaveBeenCalled();
	});

	test('a register router logs in with the register purpose', async () => {
		const ldapRouter = createLdapProtocol(fakeContext)
			.createRouter('ldap', 'register')!;

		const httpResponse = {
			locals: {} as Record<string, unknown>,
			cookie: vi.fn(),
		};

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[1]!.handle(
			{
				get: () => undefined,
				body: { identifier: 'jdoe', password: 'pw' },
				schema: {},
			} as any,
			httpResponse as any,
			vi.fn(),
		);

		expect(mockedDeps.login).toHaveBeenCalledWith(
			'ldap',
			{ identifier: 'jdoe', password: 'pw' },
			{ session: false, otp: undefined, purpose: 'register' },
		);

		expect(httpResponse.locals).toEqual({
			payload: {
				data: {
					access_token: 'access-1',
					expires: 900000,
					refresh_token: 'refresh-1',
				},
			},
		});
	});
});
