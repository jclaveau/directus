import {
	InvalidCredentialsError,
	InvalidPayloadError,
} from '@directus/errors';
import { oneLine } from '@directus/utils';
import { Router } from 'express';
import { afterEach, expect, test, vi } from 'vitest';

const logout = vi.fn();
const verifyPasswordAndOtp = vi.fn();

vi.mock('../auth/protocol-registry.js', () => {
	return { findAuthProtocol: vi.fn(), registerAuthProtocol: vi.fn() };
});

vi.mock('../utils/get-auth-providers.js', async (importOriginal) => {
	return {
		...(await importOriginal<object>()),
		getAuthProviders: vi.fn(() => []),
	};
});

const readSingleton = vi.fn();

vi.mock('../services/settings.js', () => {
	return {
		SettingsService: vi.fn(function () {
			return { readSingleton };
		}),
	};
});

vi.mock('../services/authentication.js', () => {
	return {
		AuthenticationService: vi.fn(function () {
			return { logout, verifyPasswordAndOtp };
		}),
	};
});

vi.mock('../middleware/respond.js', () => ({ respond: vi.fn() }));
vi.mock('../database/index.js', () => ({ default: vi.fn(() => 'database') }));

vi.mock('../auth/utils/reauthentication.js', () => {
	return {
		readReauthenticationExpiry: vi.fn(),
		recordReauthentication: vi.fn(),
	};
});

const {
	default: router,
	mountLoginRouters,
	mountReauthenticateRouters,
} = await import('./auth.js');

const {
	readReauthenticationExpiry,
	recordReauthentication,
} = await import(
	'../auth/utils/reauthentication.js'
);

const { getAuthProviders } = await import('../utils/get-auth-providers.js');

const { findAuthProtocol } = await import('../auth/protocol-registry.js');

afterEach(() => {
	vi.clearAllMocks();
});

const {
	REFRESH_COOKIE_OPTIONS,
	SESSION_COOKIE_OPTIONS,
} = await import('../constants.js');

test('logout clears the refresh and session cookies it was sent', async () => {
	const clearCookie = vi.fn();
	const next = vi.fn();

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/logout' && l.route.methods['post'],
	)!.route!.stack[0]!.handle(
		{
			body: { refresh_token: 'refresh-token' },
			cookies: {
				directus_refresh_token: 'refresh-token',
				directus_session_token: 'session-token',
			},
			get: vi.fn(),
			ip: '127.0.0.1',
			schema: {},
		} as any,
		{ clearCookie } as any,
		next,
	);

	expect(next).toHaveBeenCalledWith();
	expect(logout).toHaveBeenCalledWith('refresh-token');

	expect(clearCookie.mock.calls).toEqual([
		['directus_refresh_token', REFRESH_COOKIE_OPTIONS],
		['directus_session_token', SESSION_COOKIE_OPTIONS],
	]);
});

test(oneLine`
	reauthenticate writes the proof once the password checks (156 A)
`, async () => {
	const next = vi.fn();

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/reauthenticate' && l.route.methods['post'],
	)!.route!.stack.at(-2)!.handle(
		{
			accountability: { user: 'user-1', session: 'session-1' },
			body: { password: '0ld-pass' },
			schema: {},
		} as any,
		{} as any,
		next,
	);

	expect(next).toHaveBeenCalledWith();

	expect(verifyPasswordAndOtp.mock.calls).toStrictEqual([
		['user-1', '0ld-pass', undefined],
	]);

	expect(vi.mocked(recordReauthentication).mock.calls).toStrictEqual([
		['database', 'session-1', 'user-1'],
	]);
});

test('reauthenticate passes the OTP on (453 A)', async () => {
	const next = vi.fn();

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/reauthenticate' && l.route.methods['post'],
	)!.route!.stack.at(-2)!.handle(
		{
			accountability: { user: 'user-1', session: 'session-1' },
			body: { password: '0ld-pass', otp: '123456' },
			schema: {},
		} as any,
		{} as any,
		next,
	);

	expect(next).toHaveBeenCalledWith();

	expect(verifyPasswordAndOtp.mock.calls).toStrictEqual([
		['user-1', '0ld-pass', '123456'],
	]);
});

test('reauthenticate writes no proof on a wrong password', async () => {
	verifyPasswordAndOtp.mockRejectedValueOnce(new InvalidCredentialsError());
	const next = vi.fn();

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/reauthenticate' && l.route.methods['post'],
	)!.route!.stack.at(-2)!.handle(
		{
			accountability: { user: 'user-1', session: 'session-1' },
			body: { password: 'wrong' },
			schema: {},
		} as any,
		{} as any,
		next,
	);

	expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
	expect(recordReauthentication).not.toHaveBeenCalled();
});

test('reauthenticate refuses a request with no password', async () => {
	const next = vi.fn();

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/reauthenticate' && l.route.methods['post'],
	)!.route!.stack.at(-2)!.handle(
		{
			accountability: { user: 'user-1', session: 'session-1' },
			body: {},
			schema: {},
		} as any,
		{} as any,
		next,
	);

	expect(next).toHaveBeenCalledWith(new InvalidPayloadError({
		reason: '"password" is required',
	}));

	expect(verifyPasswordAndOtp).not.toHaveBeenCalled();
});

test('reauthenticate refuses a request with no user', async () => {
	const next = vi.fn();

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/reauthenticate' && l.route.methods['post'],
	)!.route!.stack.at(-2)!.handle(
		{
			accountability: { user: null },
			body: { password: '0ld-pass' },
			schema: {},
		} as any,
		{} as any,
		next,
	);

	expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
	expect(verifyPasswordAndOtp).not.toHaveBeenCalled();
});

test(oneLine`
	GET reauthenticate says the ms left of the session's proof (230 A)
`, async () => {
	vi.mocked(readReauthenticationExpiry).mockResolvedValueOnce(240_000);
	const next = vi.fn();
	const res = { locals: {} };

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/reauthenticate' && l.route.methods['get'],
	)!.route!.stack.at(-2)!.handle(
		{ accountability: { user: 'user-1', session: 'session-1' } } as any,
		res as any,
		next,
	);

	expect(next).toHaveBeenCalledWith();
	expect(res.locals).toStrictEqual({ payload: { data: { expires: 240_000 } } });

	expect(vi.mocked(readReauthenticationExpiry).mock.calls).toStrictEqual([
		['database', { user: 'user-1', session: 'session-1' }],
	]);
});

test('GET reauthenticate refuses a request with no user', async () => {
	const next = vi.fn();

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/reauthenticate' && l.route.methods['get'],
	)!.route!.stack.at(-2)!.handle(
		{ accountability: { user: null } } as any,
		{ locals: {} } as any,
		next,
	);

	expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
	expect(readReauthenticationExpiry).not.toHaveBeenCalled();
});

test(oneLine`
	mountReauthenticateRouters mounts the routers a protocol builds (160 A)
`, () => {
	const openidRouter = Router();
	const createPasswordRouter = vi.fn(() => undefined);
	const createOpenidRouter = vi.fn(() => openidRouter);

	vi.mocked(findAuthProtocol)
		.mockReturnValueOnce({
			protocolClass: vi.fn(),
			createRouter: createPasswordRouter,
		})
		.mockReturnValueOnce({
			protocolClass: vi.fn(),
			createRouter: createOpenidRouter,
		});

	vi.mocked(getAuthProviders).mockReturnValueOnce([
		{ name: 'email', protocol: 'password' },
		{ name: 'google', protocol: 'openid' },
	]);

	mountReauthenticateRouters();

	expect(createPasswordRouter)
		.toHaveBeenCalledExactlyOnceWith('email', 'reauthenticate');

	expect(createOpenidRouter)
		.toHaveBeenCalledExactlyOnceWith('google', 'reauthenticate');

	expect(router.stack.find((l: any) => l.match('/reauthenticate/google'))?.handle)
		.toBe(openidRouter);

	expect(router.stack.find((l: any) => l.match('/reauthenticate/email')))
		.toBeUndefined();
});

test('an unset provider flag follows public_registration (11 A)', async () => {
	vi.mocked(getAuthProviders).mockReturnValueOnce([
		{ name: 'github', protocol: 'oauth2' },
	]);

	readSingleton.mockResolvedValueOnce({ public_registration: true });
	const response = { locals: {} };
	const next = vi.fn();

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/' && l.route.methods['get'],
	)!.route!.stack[0]!.handle(
		{ query: {}, schema: {} } as any,
		response as any,
		next,
	);

	expect(next).toHaveBeenCalledWith();

	expect(response.locals).toEqual({
		payload: {
			data: [
				{ name: 'github', protocol: 'oauth2', allowPublicRegistration: true },
			],
		},
	});
});

test('lists the email provider like the others', async () => {
	vi.mocked(getAuthProviders).mockReturnValueOnce([
		{ name: 'email', protocol: 'password' },
	]);

	readSingleton.mockResolvedValueOnce({ public_registration: true });
	const response = { locals: {} };
	const next = vi.fn();

	// as any: request and response stubs carry only what the handler reads
	await router.stack.find(
		(l: any) => l.route?.path === '/' && l.route.methods['get'],
	)!.route!.stack[0]!.handle(
		{ query: {}, schema: {} } as any,
		response as any,
		next,
	);

	expect(next).toHaveBeenCalledWith();

	expect(response.locals).toEqual({
		payload: {
			data: [
				{ name: 'email', protocol: 'password', allowPublicRegistration: true },
			],
		},
	});
});

// Point 50 A: the router comes from the protocol's registry entry
test('mountLoginRouters mounts each provider router, skipping one not built', () => {
	const passwordRouter = Router();
	const oauth2Router = Router();
	const samlRouter = Router();
	const createPasswordRouter = vi.fn(() => passwordRouter);
	const createOAuth2Router = vi.fn(() => oauth2Router);
	const createLdapRouter = vi.fn(() => undefined);
	const createSamlRouter = vi.fn(() => samlRouter);

	vi.mocked(findAuthProtocol)
		.mockReturnValueOnce({
			protocolClass: vi.fn(),
			createRouter: createPasswordRouter,
		})
		.mockReturnValueOnce({
			protocolClass: vi.fn(),
			createRouter: createOAuth2Router,
		})
		.mockReturnValueOnce(undefined)
		.mockReturnValueOnce({
			protocolClass: vi.fn(),
			createRouter: createLdapRouter,
		})
		.mockReturnValueOnce({
			protocolClass: vi.fn(),
			createRouter: createSamlRouter,
		});

	vi.mocked(getAuthProviders).mockReturnValueOnce([
		{ name: 'email', protocol: 'password' },
		{ name: 'github', protocol: 'oauth2' },
		{ name: 'google', protocol: 'openid' },
		{ name: 'ldap', protocol: 'ldap' },
		{ name: 'okta', protocol: 'saml' },
	]);

	mountLoginRouters();

	expect(vi.mocked(findAuthProtocol).mock.calls).toEqual([
		['password'],
		['oauth2'],
		['openid'],
		['ldap'],
		['saml'],
	]);

	expect(createPasswordRouter).toHaveBeenCalledExactlyOnceWith('email', 'login');
	expect(createOAuth2Router).toHaveBeenCalledExactlyOnceWith('github', 'login');
	expect(createLdapRouter).toHaveBeenCalledExactlyOnceWith('ldap', 'login');
	expect(createSamlRouter).toHaveBeenCalledExactlyOnceWith('okta', 'login');

	expect(router.stack.find((l: any) => l.match('/login/email'))?.handle)
		.toBe(passwordRouter);

	expect(router.stack.find((l: any) => l.match('/login/github'))?.handle)
		.toBe(oauth2Router);

	expect(router.stack.find((l: any) => l.match('/login/okta'))?.handle)
		.toBe(samlRouter);

	expect(router.stack.find((l: any) => l.match('/login/google'))).toBeUndefined();
	expect(router.stack.find((l: any) => l.match('/login/ldap'))).toBeUndefined();
});
