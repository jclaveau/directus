import {
	ForbiddenError,
	InvalidCredentialsError,
	InvalidPayloadError,
	InvalidTokenError,
	ReauthenticationRequiredError,
	UserSuspendedError,
} from '@directus/errors';
import { oneLine } from '@directus/utils';
import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { getAuthProvider } from '../auth.js';
import getDatabase from '../database/index.js';
import { verifyJWT } from '../utils/jwt.js';
import { createSsoAuthRouter } from './sso-auth-router.js';
import { AddressOnOtherAccountError } from './utils/address-errors.js';
import { setAddressProofCookie } from './utils/address-proof-cookie.js';
import {
	hasLiveLoginSession,
	isUserActive,
	readLoginId,
	recordLoginReauthentication,
	refuseStaleReauthentication,
} from './utils/reauthentication.js';

const {
	mockEnv,
	mockLogin,
	mockLoggerWarn,
	mockConsume,
} = vi.hoisted(() => {
	return {
		mockLoggerWarn: vi.fn(),
		mockConsume: vi.fn(),
		mockLogin: vi.fn(async () => {
			return {
				accessToken: 'access-token',
				refreshToken: 'refresh-token',
				expires: 1,
			};
		}),
		mockEnv: {
			AUTH_PROVIDERS: [],
			PUBLIC_URL: 'http://localhost:8055',
			USER_LOGIN_URL: 'https://front.example.com/login',
			SESSION_COOKIE_NAME: 'session_cookie',
			REFRESH_TOKEN_COOKIE_NAME: 'refresh_cookie',
			RATE_LIMITER_AUTH_ENABLED: true,
			RATE_LIMITER_AUTH_POINTS: 2,
			RATE_LIMITER_AUTH_DURATION: 60,
		} as Record<string, unknown>,
	};
});

vi.mock('@directus/env', () => ({ useEnv: () => mockEnv }));
vi.mock('../auth.js', () => ({ getAuthProvider: vi.fn() }));
vi.mock('../database/index.js', () => ({ default: vi.fn() }));
vi.mock('../utils/get-secret.js', () => ({ getSecret: () => 'secret' }));
vi.mock('../utils/jwt.js', () => ({ verifyJWT: vi.fn() }));

vi.mock('./utils/reauthentication.js', async (importOriginal) => {
	return {
		...await importOriginal<typeof import('./utils/reauthentication.js')>(),
		hasLiveLoginSession: vi.fn(),
		isUserActive: vi.fn(),
		readLoginId: vi.fn(),
		recordLoginReauthentication: vi.fn(),
		refuseStaleReauthentication: vi.fn(),
	};
});

vi.mock('../rate-limiter.js', () => {
	return { createRateLimiter: () => ({ consume: mockConsume }) };
});

vi.mock('../logger/index.js', () => {
	return { useLogger: () => ({ warn: mockLoggerWarn }) };
});

vi.mock('../services/authentication.js', () => {
	return {
		// A class, as the protocol calls it with new: vitest 4 refuses new on an
		// arrow implementation.
		AuthenticationService: class {
			login = mockLogin;
		},
	};
});

vi.mock('../services/users.js', () => ({ UsersService: vi.fn() }));
vi.mock('../services/mail/index.js', () => ({ MailService: vi.fn() }));

// The real respond imports the services index, which loads app.ts and the
// controllers back into respond: a cycle the callback route never needs.
vi.mock('../middleware/respond.js', () => ({ respond: vi.fn() }));

vi.mock('./utils/address-proof-cookie.js', () => {
	return { setAddressProofCookie: vi.fn() };
});

vi.mock('../services/notifications.js', () => {
	return { NotificationsService: vi.fn() };
});

afterEach(() => {
	delete mockEnv['AUTH_SSO_MODE'];
	delete mockEnv['SESSION_COOKIE_SECURE'];
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe('the auth rate limit of an sso flow (#782)', () => {
	// Ruling 70 A: the browser opens the start route from the SSO button, so
	// past the budget it gets the login page, as the callback does (66 A).
	test.each(['login', 'link', 'register'] as const)(oneLine`
		a %s start redirects to the login page past the auth budget
	`, async (flowPurpose) => {
		mockConsume.mockRejectedValueOnce({ msBeforeNext: 45_000 });

		const responseSet = vi.fn();
		const responseRedirect = vi.fn();
		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', flowPurpose).stack as any[])
			.find((layer) => {
				return layer.route?.path === '/' && layer.route.methods.get;
			})
			.route.stack[0].handle(
				{
					cookies: {},
					ip: '203.0.113.7',
					query: {},
					get: () => undefined,
				},
				{ set: responseSet, redirect: responseRedirect },
				next,
			);

		expect(mockConsume).toHaveBeenCalledExactlyOnceWith('203.0.113.7', 1);
		expect(responseSet).toHaveBeenCalledExactlyOnceWith('Retry-After', '45');

		expect(responseRedirect).toHaveBeenCalledExactlyOnceWith(
			'https://front.example.com/login?reason=REQUESTS_EXCEEDED',
		);

		expect(next).not.toHaveBeenCalled();
	});

	// Ruling 66 A: the browser lands on the callback, so it gets the login page
	// as for the callback's other failures, not a JSON 429.
	test.each(['login', 'link', 'register'] as const)(oneLine`
		a %s callback redirects to the login page past the auth budget
	`, async (flowPurpose) => {
		mockConsume.mockRejectedValueOnce({ msBeforeNext: 45_000 });

		const responseSet = vi.fn();
		const responseRedirect = vi.fn();
		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', flowPurpose).stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack[0].handle(
				{
					cookies: {},
					ip: '203.0.113.7',
					query: {},
					get: () => undefined,
				},
				{ set: responseSet, redirect: responseRedirect },
				next,
			);

		expect(mockConsume).toHaveBeenCalledExactlyOnceWith('203.0.113.7', 1);
		expect(responseSet).toHaveBeenCalledExactlyOnceWith('Retry-After', '45');

		expect(responseRedirect).toHaveBeenCalledExactlyOnceWith(
			'https://front.example.com/login?reason=REQUESTS_EXCEEDED',
		);

		expect(next).not.toHaveBeenCalled();
	});
});

describe('the openid callback with a redirect', () => {
	test.each([
		{ mode: 'session', cookie: 'session_cookie', token: 'access-token' },
		{ mode: 'json', cookie: 'refresh_cookie', token: 'refresh-token' },
		{ mode: undefined, cookie: 'session_cookie', token: 'access-token' },
	])(oneLine`
		sets the $cookie cookie under AUTH_SSO_MODE $mode
	`, async ({ mode, cookie, token }) => {
		mockEnv['AUTH_SSO_MODE'] = mode;

		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'login',
			provider: 'sso',
			verifier: 'verifier',
			redirect: 'http://localhost:8055/admin',
			prompt: false,
		});

		const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { code: 'code' },
					get: () => undefined,
				},
				res,
				vi.fn(),
			);

		expect(res.cookie).toHaveBeenCalledWith(cookie, token, expect.anything());
		expect(res.redirect).toHaveBeenCalledWith('http://localhost:8055/admin');
	});
});

test('an openid cookie that fails to verify redirects to the login', async () => {
	vi.mocked(verifyJWT).mockImplementation(() => {
		throw new Error('jwt expired');
	});

	const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/callback' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{ cookies: {}, ip: '127.0.0.1', query: {}, get: () => undefined },
			res,
			vi.fn(),
		);

	expect(res.redirect).toHaveBeenCalledWith(
		'https://front.example.com/login?reason=INVALID_CREDENTIALS',
	);

	expect(mockLoggerWarn).toHaveBeenCalledExactlyOnceWith(
		new Error('jwt expired'),
		'[openid:sso] Couldn\'t verify the flow cookie',
	);
});

test(oneLine`
	an openid login failing unexpectedly goes back to its redirect
`, async () => {
	vi.mocked(verifyJWT).mockReturnValue({
		purpose: 'login',
		provider: 'sso',
		verifier: 'verifier',
		redirect: 'http://localhost:8055/admin?tab=1',
		prompt: false,
	});

	mockLogin.mockRejectedValueOnce(new Error('database unreachable'));

	const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/callback' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{
				cookies: {},
				ip: '127.0.0.1',
				query: { code: 'code' },
				get: () => undefined,
			},
			res,
			vi.fn(),
		);

	expect(res.redirect).toHaveBeenCalledExactlyOnceWith(
		'http://localhost:8055/admin?reason=UNKNOWN_EXCEPTION',
	);

	expect(mockLoggerWarn).toHaveBeenCalledExactlyOnceWith(
		new Error('database unreachable'),
		'[openid:sso] Unexpected error during the login',
	);
});

test.each([
	{
		title: 'carries the address proof in the fragment (173.1 A)',
		mode: 'cookie',
		extensions: {
			address: 'ann@example.com',
			providers: ['email'],
			proof: 'proof-token',
			provider: 'sso',
			canRegister: true,
		},
		location: 'http://localhost:8055/admin?reason=ADDRESS_ON_OTHER_ACCOUNT'
			+ '#proof=proof-token',
		// 452 A: the browser getting the proof is named its spender
		proofCookieCalls: [[
			expect.objectContaining({ redirect: expect.any(Function) }),
			new AddressOnOtherAccountError({
				address: 'ann@example.com',
				providers: ['email'],
				proof: 'proof-token',
				provider: 'sso',
				canRegister: true,
			}),
			'cookie',
		]],
	},
	{
		title: 'has no fragment without an address proof',
		mode: undefined,
		extensions: { address: 'ann@example.com', providers: ['email'] },
		location: 'http://localhost:8055/admin?reason=ADDRESS_ON_OTHER_ACCOUNT',
		proofCookieCalls: [],
	},
])('an address of another account $title', async ({
	mode,
	extensions,
	location,
	proofCookieCalls,
}) => {
	mockEnv['AUTH_SSO_MODE'] = mode;

	vi.mocked(verifyJWT).mockReturnValue({
		purpose: 'login',
		provider: 'sso',
		verifier: 'verifier',
		redirect: 'http://localhost:8055/admin?tab=1',
		prompt: false,
	});

	mockLogin.mockRejectedValueOnce(new AddressOnOtherAccountError(extensions));

	const responseRedirect = vi.fn();

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/callback' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{
				cookies: {},
				ip: '127.0.0.1',
				query: { code: 'code' },
				get: () => undefined,
			},
			{ cookie: vi.fn(), clearCookie: vi.fn(), redirect: responseRedirect },
			vi.fn(),
		);

	expect(responseRedirect).toHaveBeenCalledExactlyOnceWith(location);
	expect(mockLoggerWarn).not.toHaveBeenCalled();

	expect(vi.mocked(setAddressProofCookie).mock.calls)
		.toStrictEqual(proofCookieCalls);
});

// 473 A: the proof cookie takes the options of the flow's AUTH_<P>_MODE
test.each([
	{ mode: 'cookie', authMode: 'cookie' },
	{ mode: undefined, authMode: 'session' },
])(oneLine`
	an address of another account without a redirect names its proof under
	AUTH_SSO_MODE $mode
`, async ({ mode, authMode }) => {
	mockEnv['AUTH_SSO_MODE'] = mode;

	vi.mocked(verifyJWT).mockReturnValue({
		purpose: 'login',
		provider: 'sso',
		verifier: 'verifier',
		prompt: false,
	});

	mockLogin.mockRejectedValueOnce(new AddressOnOtherAccountError({
		address: 'ann@example.com',
		providers: ['email'],
		proof: 'proof-token',
		provider: 'sso',
	}));

	const next = vi.fn();
	const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/callback' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{
				cookies: {},
				ip: '127.0.0.1',
				query: { code: 'code' },
				get: () => undefined,
			},
			res,
			next,
		);

	expect(vi.mocked(setAddressProofCookie).mock.calls).toStrictEqual([[
		res,
		new AddressOnOtherAccountError({
			address: 'ann@example.com',
			providers: ['email'],
			proof: 'proof-token',
			provider: 'sso',
		}),
		authMode,
	]]);

	expect(next).toHaveBeenCalledExactlyOnceWith(new AddressOnOtherAccountError({
		address: 'ann@example.com',
		providers: ['email'],
		proof: 'proof-token',
		provider: 'sso',
	}));
});

test('an openid login failing without a redirect passes the error on', async () => {
	vi.mocked(verifyJWT).mockReturnValue({
		purpose: 'login',
		provider: 'sso',
		verifier: 'verifier',
		prompt: false,
	});

	mockLogin.mockRejectedValueOnce(new Error('database unreachable'));

	const next = vi.fn();

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/callback' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{
				cookies: {},
				ip: '127.0.0.1',
				query: { code: 'code' },
				get: () => undefined,
			},
			{ cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() },
			next,
		);

	expect(next).toHaveBeenCalledExactlyOnceWith(new Error('database unreachable'));

	expect(mockLoggerWarn).toHaveBeenCalledExactlyOnceWith(
		new Error('database unreachable'),
		'[openid:sso] Unexpected error during the login',
	);
});

describe('the openid link callback', () => {
	test('adds the identity to the account and redirects', async () => {
		vi.mocked(getDatabase).mockReturnValue('database' as any);
		vi.mocked(hasLiveLoginSession).mockResolvedValueOnce(true);

		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'link',
			provider: 'sso',
			verifier: 'verifier',
			redirect: 'http://localhost:8055/admin/users/me',
			prompt: false,
			accountUserId: 'user-1',
			loginId: 'login-1',
		});

		const getIdentity = vi.fn(async () => ({ id: 'identity-1' }));

		// as: the route reads getIdentity only
		vi.mocked(getAuthProvider).mockReturnValue({ getIdentity } as any);

		const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { code: 'code', state: 'state', iss: 'issuer' },
					get: () => undefined,
				},
				res,
				vi.fn(),
			);

		expect(getIdentity).toHaveBeenCalledWith(
			{ code: 'code', codeVerifier: 'verifier', state: 'state', iss: 'issuer' },
			{ purpose: 'link', accountUserId: 'user-1', ip: '127.0.0.1' },
		);

		expect(res.redirect).toHaveBeenCalledWith(
			'http://localhost:8055/admin/users/me',
		);

		expect(vi.mocked(hasLiveLoginSession).mock.calls)
			.toStrictEqual([['database', 'login-1', 'user-1']]);
	});

	test('without a redirect answers the identity id', async () => {
		vi.mocked(hasLiveLoginSession).mockResolvedValueOnce(true);

		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'link',
			provider: 'sso',
			verifier: 'verifier',
			prompt: false,
			accountUserId: 'user-1',
			loginId: 'login-1',
		});

		// as: the route reads getIdentity only
		vi.mocked(getAuthProvider).mockReturnValue({
			getIdentity: async () => ({ id: 'identity-1' }),
		} as any);

		const res = {
			cookie: vi.fn(),
			clearCookie: vi.fn(),
			redirect: vi.fn(),
			locals: {},
		};

		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { code: 'code' },
					get: () => undefined,
				},
				res,
				next,
			);

		expect(res.locals).toEqual({ payload: { data: { id: 'identity-1' } } });
		expect(next).toHaveBeenCalledWith();
	});

	// 451 A: a logout, or a reset ending the account's sessions, since the start
	test.each([
		{
			title: 'whose login has no live session left',
			userActive: true,
			refusal: new ForbiddenError({
				reason: 'Linking an identity requires a logged-in session',
			}),
		},
		// 38 A: a suspension ends the sessions too
		{
			title: 'of an account suspended since',
			userActive: false,
			refusal: new UserSuspendedError(),
		},
	])('refuses a link $title', async ({ userActive, refusal }) => {
		vi.mocked(hasLiveLoginSession).mockResolvedValueOnce(false);
		vi.mocked(isUserActive).mockResolvedValueOnce(userActive);

		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'link',
			provider: 'sso',
			verifier: 'verifier',
			prompt: false,
			accountUserId: 'user-1',
			loginId: 'login-1',
		});

		const getIdentity = vi.fn(async () => ({ id: 'identity-1' }));

		// as: the route reads getIdentity only
		vi.mocked(getAuthProvider).mockReturnValue({ getIdentity } as any);

		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { code: 'code' },
					get: () => undefined,
				},
				{ cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() },
				next,
			);

		expect(next).toHaveBeenCalledExactlyOnceWith(refusal);
		expect(getIdentity).not.toHaveBeenCalled();
	});

	// 451 A: a cookie signed before the link start named its login
	test('refuses a link naming no login', async () => {
		vi.mocked(isUserActive).mockResolvedValueOnce(true);

		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'link',
			provider: 'sso',
			verifier: 'verifier',
			prompt: false,
			accountUserId: 'user-1',
		});

		const getIdentity = vi.fn(async () => ({ id: 'identity-1' }));

		// as: the route reads getIdentity only
		vi.mocked(getAuthProvider).mockReturnValue({ getIdentity } as any);

		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { code: 'code' },
					get: () => undefined,
				},
				{ cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() },
				next,
			);

		expect(next).toHaveBeenCalledExactlyOnceWith(new ForbiddenError({
			reason: 'Linking an identity requires a logged-in session',
		}));

		expect(hasLiveLoginSession).not.toHaveBeenCalled();
		expect(getIdentity).not.toHaveBeenCalled();
	});
});

// 451 A: the login the link starts in, which its callback asks again
test('an openid link start signs its session\'s login in its cookie', async () => {
	vi.mocked(getDatabase).mockReturnValue('database' as any);
	vi.mocked(readLoginId).mockResolvedValueOnce('login-1');

	// as: the route reads the two code-flow methods only
	vi.mocked(getAuthProvider).mockReturnValue({
		generateCodeVerifier: () => 'verifier',
		generateAuthUrl: () => 'https://idp.example.com/authorize',
	} as any);

	const res = { cookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{
				accountability: { user: 'user-1', session: 'session-1' },
				token: 'session-1',
				cookies: { session_cookie: 'session-1' },
				query: {},
			},
			res,
			vi.fn(),
		);

	expect(jwt.decode(res.cookie.mock.calls[0]![1])).toStrictEqual({
		purpose: 'link',
		provider: 'sso',
		verifier: 'verifier',
		prompt: false,
		accountUserId: 'user-1',
		loginId: 'login-1',
		iat: expect.any(Number),
		exp: expect.any(Number),
		iss: 'directus',
	});

	expect(vi.mocked(readLoginId).mock.calls)
		.toStrictEqual([['database', 'session-1', 'user-1']]);
});

describe('the openid reauthenticate flow (160 A)', () => {
	// 5 A, 6 A: the session's login, never its token, so a refresh before the
	// callback keeps the proof; Secure as the session cookie
	test('signs the login of the session it proves in its cookie', async () => {
		mockEnv['SESSION_COOKIE_SECURE'] = true;
		vi.mocked(getDatabase).mockReturnValue('database' as any);
		vi.mocked(readLoginId).mockResolvedValueOnce('login-1');
		const generateAuthUrl = vi.fn(() => 'https://idp.example.com/authorize');

		// as: the route reads the two code-flow methods only
		vi.mocked(getAuthProvider).mockReturnValue({
			generateCodeVerifier: () => 'verifier',
			generateAuthUrl,
		} as any);

		const res = { cookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'reauthenticate').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					accountability: { user: 'user-1', session: 'session-1' },
					token: 'session-1',
					cookies: { session_cookie: 'session-1' },
					query: {},
				},
				res,
				vi.fn(),
			);

		expect(res.cookie).toHaveBeenCalledWith(
			'openid.sso.reauthenticate',
			expect.any(String),
			{ httpOnly: true, sameSite: 'lax', secure: true },
		);

		expect(jwt.decode(res.cookie.mock.calls[0]![1])).toStrictEqual({
			purpose: 'reauthenticate',
			provider: 'sso',
			verifier: 'verifier',
			prompt: false,
			accountUserId: 'user-1',
			loginId: 'login-1',
			iat: expect.any(Number),
			exp: expect.any(Number),
			iss: 'directus',
		});

		expect(vi.mocked(readLoginId).mock.calls)
			.toStrictEqual([['database', 'session-1', 'user-1']]);

		expect(generateAuthUrl).toHaveBeenCalledWith(
			'verifier',
			false,
			'reauthenticate',
			undefined,
		);
	});

	test('refuses a start without a session', async () => {
		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'reauthenticate').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle({ cookies: {}, query: {} }, {}, next);

		expect(next).toHaveBeenCalledWith(new ForbiddenError({
			reason: 'Confirming it is you requires a logged-in session',
		}));
	});

	test('writes the proof on the session and redirects', async () => {
		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'reauthenticate',
			provider: 'sso',
			verifier: 'verifier',
			redirect: 'http://localhost:8055/admin/users/me',
			prompt: false,
			accountUserId: 'user-1',
			loginId: 'login-1',
		});

		const getIdentity = vi.fn(async () => ({ id: 'identity-1' }));

		// as: the route reads getIdentity only
		vi.mocked(getAuthProvider).mockReturnValue({ getIdentity } as any);
		vi.mocked(getDatabase).mockReturnValue('database' as any);

		const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'reauthenticate').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { code: 'code', state: 'state', iss: 'issuer' },
					get: () => undefined,
				},
				res,
				vi.fn(),
			);

		expect(getIdentity).toHaveBeenCalledWith(
			{ code: 'code', codeVerifier: 'verifier', state: 'state', iss: 'issuer' },
			{ purpose: 'reauthenticate', accountUserId: 'user-1', ip: '127.0.0.1' },
		);

		expect(vi.mocked(recordLoginReauthentication).mock.calls)
			.toStrictEqual([['database', 'login-1', 'user-1']]);

		expect(res.redirect).toHaveBeenCalledWith(
			'http://localhost:8055/admin/users/me',
		);

		expect(mockLogin).not.toHaveBeenCalled();
	});

	test('writes no proof when the identity proves nothing', async () => {
		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'reauthenticate',
			provider: 'sso',
			verifier: 'verifier',
			redirect: 'http://localhost:8055/admin/users/me',
			prompt: false,
			accountUserId: 'user-1',
			loginId: 'login-1',
		});

		// as: the route reads getIdentity only
		vi.mocked(getAuthProvider).mockReturnValue({
			getIdentity: async () => {
				throw new InvalidCredentialsError();
			},
		} as any);

		const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'reauthenticate').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { code: 'code' },
					get: () => undefined,
				},
				res,
				vi.fn(),
			);

		expect(recordLoginReauthentication).not.toHaveBeenCalled();

		expect(res.redirect).toHaveBeenCalledWith(
			'http://localhost:8055/admin/users/me?reason=INVALID_CREDENTIALS',
		);
	});

	test('refuses a cookie naming no session', async () => {
		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'reauthenticate',
			provider: 'sso',
			verifier: 'verifier',
			prompt: false,
			accountUserId: 'user-1',
		});

		const getIdentity = vi.fn();

		// as: the route reads getIdentity only
		vi.mocked(getAuthProvider).mockReturnValue({ getIdentity } as any);

		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'reauthenticate').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { code: 'code' },
					get: () => undefined,
				},
				{ cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() },
				next,
			);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(getIdentity).not.toHaveBeenCalled();
		expect(recordLoginReauthentication).not.toHaveBeenCalled();
	});
});

// A reauthenticate starts on a stale proof, a link refuses one: renaming the
// first's cookie to the second's must not link.
test.each([
	{ title: 'another flow', purpose: 'reauthenticate', provider: 'sso' },
	{ title: 'another provider', purpose: 'link', provider: 'other' },
])('a link callback refuses the cookie of $title', async ({ purpose, provider }) => {
	vi.mocked(verifyJWT).mockReturnValue({
		purpose,
		provider,
		verifier: 'verifier',
		redirect: 'http://localhost:8055/admin/users/me',
		prompt: false,
		accountUserId: 'user-1',
		loginId: 'login-1',
	});

	const getIdentity = vi.fn(async () => ({ id: 'identity-1' }));

	// as: the route reads getIdentity only
	vi.mocked(getAuthProvider).mockReturnValue({ getIdentity } as any);

	const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/callback' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{
				cookies: {},
				ip: '127.0.0.1',
				query: { code: 'code' },
				get: () => undefined,
			},
			res,
			vi.fn(),
		);

	expect(getIdentity).not.toHaveBeenCalled();

	expect(res.redirect).toHaveBeenCalledExactlyOnceWith(
		'https://front.example.com/login?reason=INVALID_CREDENTIALS',
	);
});

test('an openid link started without a session is refused', async () => {
	const next = vi.fn();

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle({ cookies: {}, query: {} }, {}, next);

	expect(next).toHaveBeenCalledWith(new ForbiddenError({
		reason: 'Linking an identity requires a logged-in session',
	}));
});

describe('an openid link started on a stale proof (197 A)', () => {
	test('sends the browser to its redirect with the reason', async () => {
		vi.mocked(refuseStaleReauthentication)
			.mockRejectedValue(new ReauthenticationRequiredError());

		const res = { cookie: vi.fn(), redirect: vi.fn() };
		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle({
				accountability: { user: 'fay', session: 'fay-session' },
				cookies: { session_cookie: 'fay-session' },
				token: 'fay-session',
				query: { redirect: 'http://localhost:8055/admin?tab=identities' },
			}, res, next);

		expect(next).not.toHaveBeenCalled();

		expect(res.redirect).toHaveBeenCalledWith(
			'http://localhost:8055/admin?reason=REAUTHENTICATION_REQUIRED',
		);
	});

	test('keeps the 400 of a redirect it refuses', async () => {
		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle({
				accountability: { user: 'fay', session: 'fay-session' },
				cookies: { session_cookie: 'fay-session' },
				token: 'fay-session',
				query: { redirect: 'https://evil.example.com/admin' },
			}, {}, next);

		expect(next).toHaveBeenCalledWith(new InvalidPayloadError({
			reason: 'URL "https://evil.example.com/admin" can\'t be used to'
				+ ' redirect after login',
		}));
	});
});

test('an openid login start sends the browser to the provider', async () => {
	// as: the route reads the two code-flow methods only
	vi.mocked(getAuthProvider).mockReturnValue({
		generateCodeVerifier: () => 'verifier',
		generateAuthUrl: () => 'https://idp.example.com/authorize',
	} as any);

	const res = { cookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle({ cookies: {}, query: {} }, res, vi.fn());

	expect(res.redirect).toHaveBeenCalledWith('https://idp.example.com/authorize');
});

test('an openid login on a revoked token prompts again', async () => {
	vi.mocked(verifyJWT).mockReturnValue({
		purpose: 'login',
		provider: 'sso',
		verifier: 'verifier',
		redirect: 'http://localhost:8055/admin?tab=1&sort=-id',
		prompt: false,
	});

	mockLogin.mockRejectedValueOnce(new InvalidTokenError());

	const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/callback' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{
				cookies: {},
				ip: '127.0.0.1',
				query: { code: 'code' },
				get: () => undefined,
			},
			res,
			vi.fn(),
		);

	expect(res.redirect).toHaveBeenCalledWith(
		'./?redirect=http%3A%2F%2Flocalhost%3A8055%2Fadmin%3Ftab%3D1%26sort%3D-id'
			+ '&prompt=true',
	);
});

test(oneLine`
	an openid link on a revoked token signs its cookie again (point 26 C)
`, async () => {
	vi.mocked(hasLiveLoginSession).mockResolvedValueOnce(true);

	vi.mocked(verifyJWT).mockReturnValue({
		purpose: 'link',
		provider: 'sso',
		verifier: 'verifier',
		redirect: 'http://localhost:8055/admin/users/me',
		prompt: false,
		accountUserId: 'user-1',
		loginId: 'login-1',
	});

	const generateAuthUrl = vi.fn(() => 'https://idp.example.com/authorize');

	// as: the route reads the link and code-flow methods only
	vi.mocked(getAuthProvider).mockReturnValue({
		getIdentity: async () => {
			throw new InvalidTokenError();
		},
		generateCodeVerifier: () => 'verifier-2',
		generateAuthUrl,
	} as any);

	const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'openid', 'link').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/callback' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{
				cookies: {},
				ip: '127.0.0.1',
				query: { code: 'code' },
				get: () => undefined,
			},
			res,
			vi.fn(),
		);

	expect(res.cookie).toHaveBeenCalledWith(
		'openid.sso.link',
		expect.any(String),
		{ httpOnly: true, sameSite: 'lax', secure: false },
	);

	expect(jwt.decode(res.cookie.mock.calls[0]![1])).toMatchObject({
		verifier: 'verifier-2',
		redirect: 'http://localhost:8055/admin/users/me',
		prompt: true,
		accountUserId: 'user-1',
		loginId: 'login-1',
	});

	expect(generateAuthUrl)
		.toHaveBeenCalledWith('verifier-2', true, 'link', undefined);

	expect(res.redirect).toHaveBeenCalledWith('https://idp.example.com/authorize');
});

// Point 53 A: oauth2's router is openid's, its prefix naming the cookie
test('an oauth2 login start names its cookie after its protocol', async () => {
	// as: the route reads the two code-flow methods only
	vi.mocked(getAuthProvider).mockReturnValue({
		generateCodeVerifier: () => 'verifier',
		generateAuthUrl: () => 'https://github.com/login/oauth/authorize',
	} as any);

	const res = { cookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'oauth2', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle({ cookies: {}, query: {} }, res, vi.fn());

	expect(res.cookie).toHaveBeenCalledWith(
		'oauth2.sso.login',
		expect.any(String),
		{ httpOnly: true, sameSite: 'lax', secure: false },
	);

	expect(res.redirect).toHaveBeenCalledWith(
		'https://github.com/login/oauth/authorize',
	);
});

test('a cookie refusal adds its reason to the query of USER_LOGIN_URL', async () => {
	mockEnv['USER_LOGIN_URL'] = 'https://front.example.com/login?lang=fr';

	vi.mocked(verifyJWT).mockImplementation(() => {
		throw new Error('jwt expired');
	});

	const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

	try {
		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{ cookies: {}, ip: '127.0.0.1', query: {}, get: () => undefined },
				res,
				vi.fn(),
			);
	}
	finally {
		mockEnv['USER_LOGIN_URL'] = 'https://front.example.com/login';
	}

	expect(res.redirect.mock.calls).toStrictEqual([
		['https://front.example.com/login?lang=fr&reason=INVALID_CREDENTIALS'],
	]);
});

// Point 53 A: an oauth2 cookie refusal redirects as openid's does
test('an oauth2 cookie that fails to verify redirects to the login', async () => {
	vi.mocked(verifyJWT).mockImplementation(() => {
		throw new Error('jwt expired');
	});

	const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'oauth2', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/callback' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle(
			{ cookies: {}, ip: '127.0.0.1', query: {}, get: () => undefined },
			res,
			vi.fn(),
		);

	expect(res.redirect).toHaveBeenCalledWith(
		'https://front.example.com/login?reason=INVALID_CREDENTIALS',
	);

	expect(mockLoggerWarn).toHaveBeenCalledExactlyOnceWith(
		new Error('jwt expired'),
		'[oauth2:sso] Couldn\'t verify the flow cookie',
	);
});

test('a login start whose auth URL fails redirects to the login', async () => {
	// as: the route reads the two code-flow methods only
	vi.mocked(getAuthProvider).mockReturnValue({
		generateCodeVerifier: () => 'verifier',
		generateAuthUrl: async () => {
			throw new Error('issuer unreachable');
		},
	} as any);

	const res = { cookie: vi.fn(), redirect: vi.fn() };

	// as: express types no layer's route, the test calls its handler
	await (createSsoAuthRouter('sso', 'oauth2', 'login').stack as any[])
		.find((layer) => {
			return layer.route?.path === '/' && layer.route.methods.get;
		})
		.route.stack.at(-2).handle({ cookies: {}, query: {} }, res, vi.fn());

	expect(res.redirect).toHaveBeenCalledWith(
		'https://front.example.com/login?reason=SERVICE_UNAVAILABLE',
	);
});

describe('a login start asking no screen (92 A)', () => {
	test('sends prompt none and the login hint, its cookie says none', async () => {
		const generateAuthUrl = vi.fn(() => 'https://idp.example.com/authorize');

		// as: the route reads the two code-flow methods only
		vi.mocked(getAuthProvider).mockReturnValue({
			generateCodeVerifier: () => 'verifier',
			generateAuthUrl,
		} as any);

		const res = { cookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle({
				cookies: {},
				query: { prompt: 'none', login_hint: 'ana@x.io' },
			}, res, vi.fn());

		expect(generateAuthUrl).toHaveBeenCalledExactlyOnceWith(
			'verifier',
			'none',
			'login',
			'ana@x.io',
		);

		expect(jwt.decode(res.cookie.mock.calls[0]![1])).toMatchObject({
			prompt: 'none',
			loginHint: 'ana@x.io',
		});

		expect(res.redirect)
			.toHaveBeenCalledWith('https://idp.example.com/authorize');
	});

	test.each([
		{ queryPrompt: undefined, prompt: false },
		{ queryPrompt: 'true', prompt: true },
	])('a prompt $queryPrompt asks $prompt of the provider', async ({
		queryPrompt,
		prompt,
	}) => {
		const generateAuthUrl = vi.fn(() => 'https://idp.example.com/authorize');

		// as: the route reads the two code-flow methods only
		vi.mocked(getAuthProvider).mockReturnValue({
			generateCodeVerifier: () => 'verifier',
			generateAuthUrl,
		} as any);

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'oauth2', 'login').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle({
				cookies: {},
				query: { prompt: queryPrompt },
			}, { cookie: vi.fn(), redirect: vi.fn() }, vi.fn());

		expect(generateAuthUrl).toHaveBeenCalledExactlyOnceWith(
			'verifier',
			prompt,
			'login',
			undefined,
		);
	});

	test.each([
		{
			query: { prompt: 'login' },
			reason: 'Prompt "login" isn\'t one a login can ask',
		},
		{
			query: { prompt: '' },
			reason: 'Prompt "" isn\'t one a login can ask',
		},
		{
			query: { prompt: ['none', 'none'] },
			reason: 'Prompt ["none","none"] isn\'t one a login can ask',
		},
		{
			query: { prompt: 'none', login_hint: ['ana@x.io', 'bob@x.io'] },
			reason: 'Login hint ["ana@x.io","bob@x.io"] isn\'t one text',
		},
	])('refuses the query $query', async ({ query, reason }) => {
		const generateAuthUrl = vi.fn();

		// as: the route reads the two code-flow methods only
		vi.mocked(getAuthProvider).mockReturnValue({
			generateCodeVerifier: () => 'verifier',
			generateAuthUrl,
		} as any);

		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle({ cookies: {}, query }, {}, next);

		expect(next).toHaveBeenCalledWith(new InvalidPayloadError({ reason }));
		expect(generateAuthUrl).not.toHaveBeenCalled();
	});

	test.each([
		{
			purpose: 'link',
			queryPrompt: 'none',
			reason: 'Prompt "none" isn\'t one a link can ask',
		},
		{
			purpose: 'reauthenticate',
			queryPrompt: 'none',
			reason: 'Prompt "none" isn\'t one a reauthenticate can ask',
		},
		{
			purpose: 'register',
			queryPrompt: 'login',
			reason: 'Prompt "login" isn\'t one a register can ask',
		},
	] as const)('a $purpose start refuses the prompt $queryPrompt', async ({
		purpose,
		queryPrompt,
		reason,
	}) => {
		const generateAuthUrl = vi.fn();

		// as: the route reads the two code-flow methods only
		vi.mocked(getAuthProvider).mockReturnValue({
			generateCodeVerifier: () => 'verifier',
			generateAuthUrl,
		} as any);

		const next = vi.fn();

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', purpose).stack as any[])
			.find((layer) => {
				return layer.route?.path === '/' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle({
				cookies: {},
				query: { prompt: queryPrompt },
			}, {}, next);

		expect(next).toHaveBeenCalledWith(new InvalidPayloadError({ reason }));
		expect(generateAuthUrl).not.toHaveBeenCalled();
	});
});

describe('a provider refusing a prompt none login (92 A)', () => {
	test.each([
		'login_required',
		'interaction_required',
		'consent_required',
		'account_selection_required',
	])('%s starts the login again, asking no prompt', async (providerError) => {
		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'login',
			provider: 'sso',
			verifier: 'verifier',
			redirect: 'https://front.example.com/login?sso=sso',
			prompt: 'none',
		});

		const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { error: providerError, state: 'state' },
					get: () => undefined,
				},
				res,
				vi.fn(),
			);

		expect(res.clearCookie).toHaveBeenCalledWith('openid.sso.login');

		expect(res.redirect).toHaveBeenCalledExactlyOnceWith(
			'./?redirect=https%3A%2F%2Ffront.example.com%2Flogin%3Fsso%3Dsso',
		);

		expect(mockLogin).not.toHaveBeenCalled();
	});

	test('without a redirect starts the login again bare', async () => {
		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'register',
			provider: 'sso',
			verifier: 'verifier',
			prompt: 'none',
		});

		const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'oauth2', 'register').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { error: 'login_required' },
					get: () => undefined,
				},
				res,
				vi.fn(),
			);

		expect(res.redirect).toHaveBeenCalledExactlyOnceWith('./');
	});

	test.each([
		{
			redirect: 'https://front.example.com/login?sso=sso',
			location: './?redirect=https%3A%2F%2Ffront.example.com%2Flogin'
				+ '%3Fsso%3Dsso&login_hint=ana%2Bx%40x.io',
		},
		{
			redirect: undefined,
			location: './?login_hint=ana%2Bx%40x.io',
		},
	])('starts again to $location, keeping the login hint', async ({
		redirect,
		location,
	}) => {
		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'login',
			provider: 'sso',
			verifier: 'verifier',
			redirect,
			prompt: 'none',
			loginHint: 'ana+x@x.io',
		});

		const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { error: 'login_required' },
					get: () => undefined,
				},
				res,
				vi.fn(),
			);

		expect(res.redirect).toHaveBeenCalledExactlyOnceWith(location);
	});

	test.each([
		{
			prompt: false,
			query: { error: 'login_required', state: 'state' },
		},
		{
			prompt: 'none',
			query: { error: 'access_denied', state: 'state' },
		},
		{
			prompt: 'none',
			query: { error: 'login_required', code: 'code', state: 'state' },
		},
	])('a $prompt prompt answered $query fails as a login', async ({
		prompt,
		query,
	}) => {
		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'login',
			provider: 'sso',
			verifier: 'verifier',
			redirect: 'https://front.example.com/login?sso=sso',
			prompt,
		});

		mockLogin.mockRejectedValueOnce(new InvalidCredentialsError());

		const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query,
					get: () => undefined,
				},
				res,
				vi.fn(),
			);

		expect(res.redirect).toHaveBeenCalledExactlyOnceWith(
			'https://front.example.com/login?reason=INVALID_CREDENTIALS',
		);
	});

	test('a revoked token asks consent of a prompt none login', async () => {
		vi.mocked(verifyJWT).mockReturnValue({
			purpose: 'login',
			provider: 'sso',
			verifier: 'verifier',
			redirect: 'https://front.example.com/login?sso=sso',
			prompt: 'none',
		});

		mockLogin.mockRejectedValueOnce(new InvalidTokenError());

		const res = { cookie: vi.fn(), clearCookie: vi.fn(), redirect: vi.fn() };

		// as: express types no layer's route, the test calls its handler
		await (createSsoAuthRouter('sso', 'openid', 'login').stack as any[])
			.find((layer) => {
				return layer.route?.path === '/callback' && layer.route.methods.get;
			})
			.route.stack.at(-2).handle(
				{
					cookies: {},
					ip: '127.0.0.1',
					query: { code: 'code', state: 'state' },
					get: () => undefined,
				},
				res,
				vi.fn(),
			);

		expect(res.redirect).toHaveBeenCalledExactlyOnceWith(
			'./?redirect=https%3A%2F%2Ffront.example.com%2Flogin%3Fsso%3Dsso'
				+ '&prompt=true',
		);
	});
});
