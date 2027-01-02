import {
	InvalidCredentialsError,
	InvalidPayloadError,
} from '@directus/errors';
import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createSamlAuthRouter } from './saml-auth-router.js';

vi.mock('node:crypto', async (importOriginal) => {
	return {
		...await importOriginal<typeof import('node:crypto')>(),
		randomBytes: vi.fn(() => Buffer.from('abc')),
	};
});

afterEach(() => {
	vi.restoreAllMocks();
});

/** The context core gives the factory, its kit's helpers stubbed */
function createFakeContext() {
	return {
		env: {
			SESSION_COOKIE_NAME: 'directus_session_token',
			REFRESH_TOKEN_COOKIE_NAME: 'directus_refresh_token',
		} as Record<string, string>,
		logger: { warn: vi.fn() },
		services: { AuthenticationService: vi.fn() },
		auth: {
			getAuthProvider: vi.fn(),
			asyncHandler: (routeHandler: any) => {
				return (req: any, res: any, next: any) => {
					return Promise.resolve(routeHandler(req, res, next)).catch(next);
				};
			},
			respond: vi.fn(),
			checkAuthRateLimit: vi.fn(),
			checkCallbackRateLimit: vi.fn(),
			spendRegistrationBudgetOrRedirect: vi.fn(async () => false),
			isLoginRedirectAllowed: vi.fn(() => true),
			readProvenLinkUser: vi.fn(async () => 'user-1'),
			FLOW_PURPOSES: ['login', 'link', 'register', 'reauthenticate'],
			toFlowCookieName: (
				protocolName: string,
				providerName: string,
				flowPurpose: string,
			) => `${protocolName}.${providerName}.${flowPurpose}`,
			verifyJWT: vi.fn(),
			getSecret: vi.fn(() => 'secret'),
			SESSION_COOKIE_OPTIONS: { httpOnly: true, sameSite: 'lax' },
			REFRESH_COOKIE_OPTIONS: { httpOnly: true, sameSite: 'strict' },
		},
	};
}

describe('createSamlAuthRouter routes', () => {
	test('a login router mounts its start, metadata, logout and ACS', () => {
		// as any: the context stub carries only what the router reads
		expect(createSamlAuthRouter(
			createFakeContext() as any,
			'saml',
			'login',
		).stack.map((layer: any) => layer.route?.path))
			.toStrictEqual(['/', '/metadata', '/logout', '/acs']);
	});

	test('a link router mounts its start alone', () => {
		// as any: the context stub carries only what the router reads
		expect(createSamlAuthRouter(
			createFakeContext() as any,
			'saml',
			'link',
		).stack.map((layer: any) => layer.route?.path)).toStrictEqual(['/']);
	});
});

// #782: a flow's start and the ACS spend the auth budget of the IP first
describe('createSamlAuthRouter auth rate limit', () => {
	test.each(['login', 'link', 'register'] as const)(
		'a %s start spends the auth budget first',
		(flowPurpose) => {
			const fakeContext = createFakeContext();

			// as any: the context stub carries only what the router reads
			expect(createSamlAuthRouter(
				fakeContext as any,
				'saml',
				flowPurpose,
			).stack.find(
				(layer: any) => layer.route?.path === '/' && layer.route.methods['get'],
			)!.route!.stack[0]!.handle).toBe(fakeContext.auth.checkAuthRateLimit);
		},
	);

	// Ruling 66 A: past the budget the ACS redirects to the login page, as a
	// callback does, instead of a JSON 429.
	test('the ACS spends the auth budget first, as a callback', () => {
		const fakeContext = createFakeContext();

		// as any: the context stub carries only what the router reads
		expect(createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack[0]!.handle).toBe(fakeContext.auth.checkCallbackRateLimit);
	});
});

describe('createSamlAuthRouter / (point 29.2 A)', () => {
	test('a link start signs its flow cookie, the nonce its RelayState', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				createLoginRequest: vi.fn(() => {
					return {
						id: 'request-1',
						context: 'https://idp.example.com/sso?SAMLRequest=x',
					};
				}),
			},
			idp: {},
		});

		const signFlow = vi.spyOn(jwt, 'sign')
			.mockReturnValueOnce('flow-token' as any);

		const cookie = vi.fn();
		const redirect = vi.fn();
		const linkRequest = { query: {}, accountability: { user: 'user-1' } };

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'link').stack.find(
			(layer: any) => layer.route?.path === '/' && layer.route.methods['get'],
		)!.route!.stack.at(-1)!.handle(
			linkRequest as any,
			{ cookie, redirect } as any,
			vi.fn(),
		);

		expect(fakeContext.auth.readProvenLinkUser)
			.toHaveBeenCalledExactlyOnceWith(linkRequest);

		expect(signFlow).toHaveBeenCalledWith(
			{
				purpose: 'link',
				accountUserId: 'user-1',
				redirect: null,
				requestId: 'request-1',
				nonce: 'YWJj',
			},
			'secret',
			{ expiresIn: '5m', issuer: 'directus' },
		);

		expect(cookie).toHaveBeenCalledWith('saml.saml.link', 'flow-token', {
			httpOnly: true,
			sameSite: 'none',
			secure: true,
			maxAge: 300_000,
		});

		expect(redirect).toHaveBeenCalledWith(
			'https://idp.example.com/sso?SAMLRequest=x&RelayState=YWJj',
		);
	});

	test('a login start keeps its redirect and no link user', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				createLoginRequest: vi.fn(() => {
					return { id: 'request-1', context: 'https://idp.example.com/sso' };
				}),
			},
			idp: {},
		});

		const signFlow = vi.spyOn(jwt, 'sign')
			.mockReturnValueOnce('flow-token' as any);

		const redirect = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/' && layer.route.methods['get'],
		)!.route!.stack.at(-1)!.handle(
			{ query: { redirect: '/admin/content' } } as any,
			{ cookie: vi.fn(), redirect } as any,
			vi.fn(),
		);

		expect(fakeContext.auth.isLoginRedirectAllowed)
			.toHaveBeenCalledExactlyOnceWith('/admin/content', 'saml');

		expect(fakeContext.auth.readProvenLinkUser).not.toHaveBeenCalled();

		expect(signFlow).toHaveBeenCalledWith(
			{
				purpose: 'login',
				accountUserId: null,
				redirect: '/admin/content',
				requestId: 'request-1',
				nonce: 'YWJj',
			},
			'secret',
			{ expiresIn: '5m', issuer: 'directus' },
		);

		expect(redirect).toHaveBeenCalledWith(
			'https://idp.example.com/sso?RelayState=YWJj',
		);
	});

	test('refuses a redirect the allow list rejects', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.isLoginRedirectAllowed.mockReturnValueOnce(false);

		const next = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/' && layer.route.methods['get'],
		)!.route!.stack.at(-1)!.handle(
			{ query: { redirect: 'https://evil.example.com' } } as any,
			{ cookie: vi.fn(), redirect: vi.fn() } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidPayloadError({
			reason: 'URL "https://evil.example.com" can\'t be used to redirect'
				+ ' after login',
		}));

		expect(fakeContext.auth.getAuthProvider).not.toHaveBeenCalled();
	});
});

describe('createSamlAuthRouter /metadata', () => {
	test('sends the SP metadata as XML', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: { getMetadata: vi.fn(() => '<EntityDescriptor/>') },
			idp: {},
		});

		const send = vi.fn();
		const header = vi.fn(() => ({ send }));

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => {
				return layer.route?.path === '/metadata' && layer.route.methods['get'];
			},
		)!.route!.stack[0]!.handle({} as any, { header } as any, vi.fn());

		expect(fakeContext.auth.getAuthProvider)
			.toHaveBeenCalledExactlyOnceWith('saml');

		expect(header).toHaveBeenCalledExactlyOnceWith('Content-Type', 'text/xml');
		expect(send).toHaveBeenCalledExactlyOnceWith('<EntityDescriptor/>');
	});
});

describe('createSamlAuthRouter /logout', () => {
	test('ends the session of its cookie and clears it', async () => {
		const fakeContext = createFakeContext();
		const logout = vi.fn();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				createLogoutRequest: vi.fn(() => {
					return { context: 'https://idp.example.com/logout' };
				}),
			},
			idp: {},
		});

		fakeContext.services.AuthenticationService.mockImplementation(function () {
			return { logout };
		});

		const clearCookie = vi.fn();
		const redirect = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => {
				return layer.route?.path === '/logout' && layer.route.methods['post'];
			},
		)!.route!.stack[0]!.handle(
			{
				body: {},
				cookies: { directus_session_token: 'session-token' },
				accountability: null,
				schema: 'schema-overview',
			} as any,
			{ clearCookie, redirect } as any,
			vi.fn(),
		);

		expect(fakeContext.services.AuthenticationService)
			.toHaveBeenCalledExactlyOnceWith({
				accountability: null,
				schema: 'schema-overview',
			});

		expect(logout).toHaveBeenCalledWith('session-token');

		expect(clearCookie).toHaveBeenCalledWith(
			'directus_session_token',
			{ httpOnly: true, sameSite: 'lax' },
		);

		expect(redirect).toHaveBeenCalledWith('https://idp.example.com/logout');
	});

	test('with no session cookie, only redirects to the IdP', async () => {
		const fakeContext = createFakeContext();
		const logout = vi.fn();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				createLogoutRequest: vi.fn(() => {
					return { context: 'https://idp.example.com/logout' };
				}),
			},
			idp: {},
		});

		fakeContext.services.AuthenticationService.mockImplementation(function () {
			return { logout };
		});

		const clearCookie = vi.fn();
		const redirect = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => {
				return layer.route?.path === '/logout' && layer.route.methods['post'];
			},
		)!.route!.stack[0]!.handle(
			{ body: {}, cookies: {}, schema: 'schema-overview' } as any,
			{ clearCookie, redirect } as any,
			vi.fn(),
		);

		expect(logout).not.toHaveBeenCalled();
		expect(clearCookie).not.toHaveBeenCalled();
		expect(redirect).toHaveBeenCalledWith('https://idp.example.com/logout');
	});
});

// Point 64 A: a SAML register creates the account at the ACS, so it spends
// the budget of `/users/register/email`, as the sso register callback does.
// Ruling 68 A: past it, the kit redirects to the login page.
describe('createSamlAuthRouter /acs registration budget (point 64 A)', () => {
	test('a register past the budget ends at the kit\'s redirect', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.verifyJWT.mockReturnValueOnce({
			purpose: 'register',
			accountUserId: null,
			redirect: '/admin/login',
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		const parseLoginResponse = vi.fn();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: { parseLoginResponse },
			idp: {},
		});

		fakeContext.auth.spendRegistrationBudgetOrRedirect.mockResolvedValueOnce(
			true,
		);

		const fakeRequest = {
			body: { RelayState: 'YWJj' },
			cookies: { 'saml.saml.register': 'flow-token' },
			schema: {},
		};

		const fakeResponse = { clearCookie: vi.fn(), redirect: vi.fn() };
		const next = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(fakeRequest as any, fakeResponse as any, next);

		expect(fakeContext.auth.spendRegistrationBudgetOrRedirect)
			.toHaveBeenCalledExactlyOnceWith(fakeRequest, fakeResponse);

		expect(parseLoginResponse).not.toHaveBeenCalled();
		expect(fakeResponse.clearCookie).not.toHaveBeenCalled();
		expect(fakeResponse.redirect).not.toHaveBeenCalled();
		expect(next).not.toHaveBeenCalled();
	});

	test('a login spends no registration budget', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.verifyJWT.mockReturnValueOnce({
			purpose: 'login',
			accountUserId: null,
			redirect: '/admin/login',
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					throw new InvalidCredentialsError();
				}),
			},
			idp: {},
		});

		const redirect = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.login': 'flow-token' },
				schema: {},
			} as any,
			{ clearCookie: vi.fn(), redirect } as any,
			vi.fn(),
		);

		expect(fakeContext.auth.spendRegistrationBudgetOrRedirect)
			.not.toHaveBeenCalled();

		expect(redirect).toHaveBeenCalledExactlyOnceWith(
			'/admin/login?reason=INVALID_CREDENTIALS',
		);
	});
});

describe('createSamlAuthRouter /acs (point 29.2 A)', () => {
	test('links the identity to the account its flow cookie names', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.verifyJWT.mockReturnValueOnce({
			purpose: 'link',
			accountUserId: 'user-1',
			redirect: null,
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		const getIdentity = vi.fn(async () => ({ id: 'identity-1' }));

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return {
						extract: {
							attributes: { uid: 'ada' },
							response: { inResponseTo: 'request-1' },
						},
					};
				}),
			},
			idp: {},
			getIdentity,
		});

		const clearCookie = vi.fn();
		const locals: Record<string, unknown> = {};
		const next = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.link': 'flow-token' },
				schema: {},
				accountability: { ip: '203.0.113.7' },
			} as any,
			{ clearCookie, locals } as any,
			next,
		);

		expect(fakeContext.auth.verifyJWT)
			.toHaveBeenCalledExactlyOnceWith('flow-token', 'secret');

		expect(getIdentity).toHaveBeenCalledWith(
			{ uid: 'ada' },
			{ purpose: 'link', accountUserId: 'user-1', ip: '203.0.113.7' },
		);

		expect(clearCookie).toHaveBeenCalledWith('saml.saml.link', {
			httpOnly: true,
			sameSite: 'none',
			secure: true,
		});

		expect(locals).toStrictEqual({ payload: { data: { id: 'identity-1' } } });
		expect(next).toHaveBeenCalledWith();
	});

	test('a link with a redirect goes back to it', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.verifyJWT.mockReturnValueOnce({
			purpose: 'link',
			accountUserId: 'user-1',
			redirect: '/admin/users/me',
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return {
						extract: {
							attributes: { uid: 'ada' },
							response: { inResponseTo: 'request-1' },
						},
					};
				}),
			},
			idp: {},
			getIdentity: vi.fn(async () => ({ id: 'identity-1' })),
		});

		const redirect = vi.fn();
		const locals: Record<string, unknown> = {};

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.link': 'flow-token' },
				schema: {},
			} as any,
			{ clearCookie: vi.fn(), redirect, locals } as any,
			vi.fn(),
		);

		expect(redirect).toHaveBeenCalledExactlyOnceWith('/admin/users/me');
		expect(locals).toStrictEqual({});
	});

	test('refuses an answer to another request than its flow\'s', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.verifyJWT.mockReturnValueOnce({
			purpose: 'link',
			accountUserId: 'user-1',
			redirect: null,
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		const getIdentity = vi.fn();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return {
						extract: {
							attributes: { uid: 'ada' },
							response: { inResponseTo: 'request-9' },
						},
					};
				}),
			},
			idp: {},
			getIdentity,
		});

		const next = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.link': 'flow-token' },
				schema: {},
			} as any,
			{ clearCookie: vi.fn(), locals: {} } as any,
			next,
		);

		expect(fakeContext.logger.warn.mock.calls).toEqual([
			['[saml:saml] The response answers another request than its flow\'s'],
			[
				new InvalidCredentialsError(),
				'[saml:saml] Unexpected error during SAML login',
			],
		]);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(getIdentity).not.toHaveBeenCalled();
	});

	test('refuses an answer to a flow that names no request', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.verifyJWT.mockReturnValueOnce({
			purpose: 'login',
			accountUserId: null,
			redirect: null,
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return { extract: { attributes: { uid: 'ada' } } };
				}),
			},
			idp: {},
		});

		const next = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.login': 'flow-token' },
				schema: {},
			} as any,
			{ clearCookie: vi.fn(), locals: {} } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(fakeContext.services.AuthenticationService).not.toHaveBeenCalled();
	});

	test('only logs in an answer whose nonce no cookie holds', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return {
						extract: {
							attributes: { uid: 'ada' },
							response: { inResponseTo: 'request-1' },
						},
					};
				}),
			},
			idp: {},
		});

		const login = vi.fn(async () => {
			throw new InvalidCredentialsError();
		});

		fakeContext.services.AuthenticationService.mockImplementation(function () {
			return { login };
		});

		const redirect = vi.fn();
		const next = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{ body: { RelayState: 'YWJj' }, cookies: {}, schema: {} } as any,
			{ redirect, locals: {} } as any,
			next,
		);

		expect(login).toHaveBeenCalledWith(
			'saml',
			{ uid: 'ada' },
			{ session: true, purpose: 'login' },
		);

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			new InvalidCredentialsError(),
			'[saml:saml] Unexpected error during SAML login',
		);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(redirect).not.toHaveBeenCalled();
	});

	test('skips a cookie it cannot verify and one of another nonce', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.verifyJWT
			.mockImplementationOnce(() => {
				throw new Error('jwt expired');
			})
			.mockReturnValueOnce({
				purpose: 'link',
				accountUserId: 'user-1',
				redirect: null,
				requestId: 'request-1',
				nonce: 'other-nonce',
			});

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return { extract: { attributes: { uid: 'ada' } } };
				}),
			},
			idp: {},
		});

		const login = vi.fn(async () => {
			return {
				accessToken: 'access-token',
				refreshToken: 'refresh-token',
				expires: 900_000,
			};
		});

		fakeContext.services.AuthenticationService.mockImplementation(function () {
			return { login };
		});

		const clearCookie = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: {
					'saml.saml.login': 'expired-token',
					'saml.saml.link': 'flow-token',
				},
				schema: {},
			} as any,
			{ clearCookie, locals: {} } as any,
			vi.fn(),
		);

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			new Error('jwt expired'),
			'[saml:saml] Couldn\'t verify the SAML flow cookie',
		);

		expect(clearCookie).not.toHaveBeenCalled();

		expect(login).toHaveBeenCalledWith(
			'saml',
			{ uid: 'ada' },
			{ session: true, purpose: 'login' },
		);
	});

	test('registers the account of a register flow', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.verifyJWT.mockReturnValueOnce({
			purpose: 'register',
			accountUserId: null,
			redirect: '/admin/users/me',
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return {
						extract: {
							attributes: { uid: 'ada' },
							response: { inResponseTo: 'request-1' },
						},
					};
				}),
			},
			idp: {},
		});

		const login = vi.fn(async () => {
			return {
				accessToken: 'access-token',
				refreshToken: 'refresh-token',
				expires: 900_000,
			};
		});

		fakeContext.services.AuthenticationService.mockImplementation(function () {
			return { login };
		});

		const cookie = vi.fn();
		const redirect = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.register': 'flow-token' },
				schema: {},
			} as any,
			{ clearCookie: vi.fn(), cookie, redirect, locals: {} } as any,
			vi.fn(),
		);

		expect(login).toHaveBeenCalledWith(
			'saml',
			{ uid: 'ada' },
			{ session: true, purpose: 'register' },
		);

		expect(cookie).toHaveBeenCalledExactlyOnceWith(
			'directus_session_token',
			'access-token',
			{ httpOnly: true, sameSite: 'lax' },
		);

		expect(redirect).toHaveBeenCalledWith('/admin/users/me');
	});
});

describe('createSamlAuthRouter /acs', () => {
	test('sets the refresh cookie of a cookie-mode login', async () => {
		const fakeContext = createFakeContext();

		fakeContext.env['AUTH_SAML_MODE'] = 'cookie';

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return {
						extract: {
							attributes: {},
							response: { inResponseTo: 'request-1' },
						},
					};
				}),
			},
			idp: {},
		});

		fakeContext.auth.verifyJWT.mockReturnValueOnce({
			purpose: 'login',
			accountUserId: null,
			redirect: 'https://app.example.com/',
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		fakeContext.services.AuthenticationService.mockImplementation(function () {
			return {
				login: vi.fn(async () => {
					return {
						accessToken: 'access-token',
						refreshToken: 'refresh-token',
						expires: 900_000,
					};
				}),
			};
		});

		const cookie = vi.fn();
		const redirect = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.login': 'flow-token' },
				schema: {},
			} as any,
			{ cookie, clearCookie: vi.fn(), redirect, locals: {} } as any,
			vi.fn(),
		);

		expect(cookie).toHaveBeenCalledWith(
			'directus_refresh_token',
			'refresh-token',
			{ httpOnly: true, sameSite: 'strict' },
		);

		expect(redirect).toHaveBeenCalledWith('https://app.example.com/');
	});

	test('answers the tokens of a login with no redirect', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return { extract: { attributes: { uid: 'ada' } } };
				}),
			},
			idp: {},
		});

		fakeContext.services.AuthenticationService.mockImplementation(function () {
			return {
				login: vi.fn(async () => {
					return {
						accessToken: 'access-token',
						refreshToken: 'refresh-token',
						expires: 900_000,
					};
				}),
			};
		});

		const cookie = vi.fn();
		const locals: Record<string, unknown> = {};
		const next = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{ cookies: {}, schema: {} } as any,
			{ cookie, locals } as any,
			next,
		);

		expect(locals).toStrictEqual({
			payload: {
				data: {
					access_token: 'access-token',
					refresh_token: 'refresh-token',
					expires: 900_000,
				},
			},
		});

		expect(cookie).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledWith();
	});

	test('an unsolicited answer goes back to its RelayState path', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					throw new InvalidCredentialsError();
				}),
			},
			idp: {},
		});

		const redirect = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{ body: { RelayState: '/admin/content' }, cookies: {} } as any,
			{ redirect, locals: {} } as any,
			vi.fn(),
		);

		expect(fakeContext.auth.isLoginRedirectAllowed)
			.toHaveBeenCalledExactlyOnceWith('/admin/content', 'saml');

		expect(redirect).toHaveBeenCalledExactlyOnceWith(
			'/admin/content?reason=INVALID_CREDENTIALS',
		);

		expect(fakeContext.logger.warn).not.toHaveBeenCalled();
	});

	test('an unexpected error goes back to the RelayState URL', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					throw new Error('bad signature');
				}),
			},
			idp: {},
		});

		const redirect = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{
				body: { RelayState: 'https://app.example.com/done?tab=1' },
				cookies: {},
			} as any,
			{ redirect, locals: {} } as any,
			vi.fn(),
		);

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			new Error('bad signature'),
			'[saml:saml] Unexpected error during SAML login',
		);

		expect(redirect).toHaveBeenCalledExactlyOnceWith(
			'https://app.example.com/done?reason=UNKNOWN_EXCEPTION',
		);
	});

	test('a protocol-relative RelayState is no redirect', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					throw new InvalidCredentialsError();
				}),
			},
			idp: {},
		});

		const redirect = vi.fn();
		const next = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{ body: { RelayState: '//evil.example.com' }, cookies: {} } as any,
			{ redirect, locals: {} } as any,
			next,
		);

		expect(fakeContext.auth.isLoginRedirectAllowed).not.toHaveBeenCalled();
		expect(redirect).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
	});

	test('a RelayState the allow list rejects is no redirect', async () => {
		const fakeContext = createFakeContext();

		fakeContext.auth.isLoginRedirectAllowed.mockReturnValueOnce(false);

		fakeContext.auth.getAuthProvider.mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					throw new InvalidCredentialsError();
				}),
			},
			idp: {},
		});

		const redirect = vi.fn();
		const next = vi.fn();

		// as any: the context, request and response stubs carry only what the
		// handler reads
		await createSamlAuthRouter(fakeContext as any, 'saml', 'login').stack.find(
			(layer: any) => layer.route?.path === '/acs' && layer.route.methods['post'],
		)!.route!.stack.at(-2)!.handle(
			{ body: { RelayState: 'https://evil.example.com/' }, cookies: {} } as any,
			{ redirect, locals: {} } as any,
			next,
		);

		expect(redirect).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
	});
});
