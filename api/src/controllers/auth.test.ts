import { Router } from 'express';
import { expect, test, vi } from 'vitest';

const logout = vi.fn();

vi.mock('../auth/protocols/index.js', () => {
	return {
		createLDAPAuthRouter: vi.fn(),
		createPasswordAuthRouter: vi.fn(() => Router()),
		createOAuth2AuthRouter: vi.fn(),
		createOpenIDAuthRouter: vi.fn(),
		createSAMLAuthRouter: vi.fn(),
	};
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
			return { logout };
		}),
	};
});

vi.mock('../middleware/respond.js', () => ({ respond: vi.fn() }));

const { default: router, mountLoginRouters } = await import('./auth.js');
const { getAuthProviders } = await import('../utils/get-auth-providers.js');

const {
	createOAuth2AuthRouter,
	createOpenIDAuthRouter,
	createPasswordAuthRouter,
	createSAMLAuthRouter,
} = await import('../auth/protocols/index.js');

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

test('mountLoginRouters mounts each provider router, skipping one not built', () => {
	const passwordRouter = Router();
	const oauth2Router = Router();
	const openidRouter = Router();
	const samlRouter = Router();

	vi.mocked(createPasswordAuthRouter).mockReturnValueOnce(passwordRouter);
	vi.mocked(createOAuth2AuthRouter).mockReturnValueOnce(oauth2Router);
	vi.mocked(createOpenIDAuthRouter).mockReturnValueOnce(openidRouter);
	vi.mocked(createSAMLAuthRouter).mockReturnValueOnce(samlRouter);

	vi.mocked(getAuthProviders).mockReturnValueOnce([
		{ name: 'email', protocol: 'password' },
		{ name: 'github', protocol: 'oauth2' },
		{ name: 'google', protocol: 'openid' },
		{ name: 'ldap', protocol: 'ldap' },
		{ name: 'okta', protocol: 'saml' },
	]);

	mountLoginRouters();

	expect(router.stack.find((l: any) => l.match('/login/email'))?.handle)
		.toBe(passwordRouter);

	expect(router.stack.find((l: any) => l.match('/login/github'))?.handle)
		.toBe(oauth2Router);

	expect(router.stack.find((l: any) => l.match('/login/google'))?.handle)
		.toBe(openidRouter);

	expect(router.stack.find((l: any) => l.match('/login/okta'))?.handle)
		.toBe(samlRouter);

	expect(router.stack.find((l: any) => l.match('/login/ldap'))).toBeUndefined();
});
