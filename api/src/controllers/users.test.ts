import {
	ForbiddenError,
	InvalidCredentialsError,
	InvalidPayloadError,
	InvalidQueryError,
	ReauthenticationRequiredError,
} from '@directus/errors';
import { oneLine } from '@directus/utils';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const updateOne = vi.fn();
const readOne = vi.fn();
const removeAccountIdentity = vi.fn();
const addEmailIdentity = vi.fn();
const updateAccountIdentity = vi.fn();
const requestIdentityVerification = vi.fn();
const verifyEmailIdentity = vi.fn();

vi.mock('../services/users.js', () => {
	return {
		UsersService: vi.fn(function () {
			return {
				updateOne,
				readOne,
			};
		}),
	};
});

vi.mock('../utils/get-auth-providers.js', () => {
	return {
		getAuthProviders: () => {
			return [
				{ name: 'github', protocol: 'oauth2' },
				{ name: 'okta', protocol: 'openid' },
				{ name: 'ldap', protocol: 'ldap' },
				{ name: 'saml', protocol: 'saml' },
			];
		},
	};
});

// Point 50 A: each protocol's router comes from its registry entry
vi.mock('../auth/protocol-registry.js', () => {
	return {
		findAuthProtocol: (protocolName: string) => {
			return {
				protocolClass: vi.fn(),
				createRouter: (providerName: string, flowPurpose: string) => {
					return Object.assign(() => {}, {
						routedBy: `${protocolName} ${providerName} ${flowPurpose}`,
					});
				},
			};
		},
	};
});

const readIdentity = vi.fn();

vi.mock('../services/items.js', () => {
	return {
		ItemsService: vi.fn(function () {
			return { readOne: readIdentity };
		}),
	};
});

vi.mock('../services/user-identities.js', () => {
	return {
		UserIdentitiesService: vi.fn(function () {
			return {
				readOne: readIdentity,
				removeAccountIdentity,
				addEmailIdentity,
				updateAccountIdentity,
				requestIdentityVerification,
				verifyEmailIdentity,
			};
		}),
	};
});

vi.mock('../services/authentication.js', () => ({ AuthenticationService: vi.fn() }));
vi.mock('../services/meta.js', () => ({ MetaService: vi.fn() }));
const generateTFA = vi.fn();
const verifyPassword = vi.fn();

vi.mock('../services/tfa.js', () => {
	return {
		TFAService: vi.fn(function () {
			return { generateTFA };
		}),
	};
});

vi.mock('../database/index.js', () => ({ default: vi.fn(() => 'database') }));

vi.mock('../auth/utils/reauthentication.js', () => {
	return { refuseStaleReauthentication: vi.fn() };
});

vi.mock('../middleware/respond.js', () => ({ respond: vi.fn() }));

vi.mock('../middleware/rate-limiter-registration.js', () => {
	return { default: vi.fn(), checkRegistrationCallbackLimit: vi.fn() };
});

const scopedCachePurgeEnabled = vi.fn();

vi.mock('../scoped-cache/index.js', () => {
	return { scopedCachePurgeEnabled: () => scopedCachePurgeEnabled() };
});

const { default: router, mountLinkAndRegisterRouters } = await import('./users.js');
const { AuthenticationService } = await import('../services/authentication.js');

const { refuseStaleReauthentication } = await import(
	'../auth/utils/reauthentication.js'
);

const {
	default: checkRegistrationRateLimit,
	checkRegistrationCallbackLimit,
} = await import('../middleware/rate-limiter-registration.js');

mountLinkAndRegisterRouters();

async function trackPage() {
	const next = vi.fn();

	// router.patch('/me/track/page', asyncHandler(fn), respond) registers one Route
	// layer whose own stack holds [handler, respond]; drive the bare handler here.
	const layer = router.stack.find((l: any) => l.route?.path === '/me/track/page');

	await layer!.route!.stack[0]!.handle(
		{
			accountability: { user: 'u-1' },
			schema: {},
			body: { last_page: '/content/articles' },
		} as any,
		{ locals: {} } as any,
		next,
	);

	return { next };
}

describe('users controller /me/track/page', () => {
	beforeEach(() => vi.clearAllMocks());

	test(oneLine`
		lets the scoped purge hear the write, so /users/me follows — the user's own
		slices only, the bare pin any session could drain at the limiter's rate stays
	`, async () => {
		scopedCachePurgeEnabled.mockReturnValue(true);

		const { next } = await trackPage();

		expect(updateOne).toHaveBeenCalledWith(
			'u-1',
			{ last_page: '/content/articles' },
			{ autoPurgeCache: true, purgeBareFingerprint: false },
		);

		expect(next).toHaveBeenCalledWith();
	});

	test(oneLine`
		keeps the cache silent in full mode, where the purge is a flush
	`, async () => {
		scopedCachePurgeEnabled.mockReturnValue(false);

		const { next } = await trackPage();

		expect(updateOne).toHaveBeenCalledWith(
			'u-1',
			{ last_page: '/content/articles' },
			{ autoPurgeCache: false, purgeBareFingerprint: false },
		);

		expect(next).toHaveBeenCalledWith();
	});
});

describe('users controller PATCH /:pk', () => {
	beforeEach(() => vi.clearAllMocks());

	test('passes mutationBatching to the update', async () => {
		updateOne.mockResolvedValueOnce('u-2');
		readOne.mockResolvedValueOnce({ id: 'u-2' });

		await router.stack.find((l: any) => {
			return l.route?.path === '/:pk' && l.route.methods.patch;
		})!.route!.stack[0]!.handle(
			{
				accountability: null,
				schema: {},
				params: { pk: 'u-2' },
				query: { mutationBatching: 'preserveMutationOrder' },
				body: { first_name: 'Ada' },
				sanitizedQuery: {},
			} as any,
			{ locals: {} } as any,
			vi.fn(),
		);

		expect(updateOne).toHaveBeenCalledWith(
			'u-2',
			{ first_name: 'Ada' },
			{ mutationBatching: 'preserveMutationOrder' },
		);
	});

	test('refuses an unknown mutationBatching before updating', async () => {
		const next = vi.fn();

		await router.stack.find((l: any) => {
			return l.route?.path === '/:pk' && l.route.methods.patch;
		})!.route!.stack[0]!.handle(
			{
				accountability: null,
				schema: {},
				params: { pk: 'u-2' },
				query: { mutationBatching: 'batchEverything' },
				body: { first_name: 'Ada' },
				sanitizedQuery: {},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidQueryError({
			reason: '"mutationBatching" must be one of minimizeMutations, '
				+ 'preserveMutationOrder, disableBatching',
		}));

		expect(updateOne).not.toHaveBeenCalled();
	});
});

describe('users controller DELETE /me/identities/:identity', () => {
	beforeEach(() => vi.clearAllMocks());

	test('removes the identity from the session account', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities/:identity'
				&& l.route.methods.delete === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				params: { identity: 'identity-2' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(removeAccountIdentity).toHaveBeenCalledWith('u-1', 'identity-2');
		expect(next).toHaveBeenCalledWith();
	});

	test('refuses a request without a session user', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities/:identity'
				&& l.route.methods.delete === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: null },
				schema: {},
				params: { identity: 'identity-2' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(removeAccountIdentity).not.toHaveBeenCalled();
	});
});

describe('users controller POST /me/tfa/generate (157 A)', () => {
	beforeEach(() => {
		vi.clearAllMocks();

		vi.mocked(AuthenticationService).mockImplementation(function () {
			return { verifyPassword } as any;
		});

		generateTFA.mockResolvedValue({ url: 'otpauth://x', secret: 'S3CR3T' });
	});

	test('takes a fresh proof in place of a password', async () => {
		const next = vi.fn();
		const response = { locals: {} };

		// as any: request and response stubs carry only what the handler reads
		await router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/generate/' && l.route.methods.post;
		})!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1', session: 'session-1' },
				body: {},
				schema: {},
			} as any,
			response as any,
			next,
		);

		expect(vi.mocked(refuseStaleReauthentication).mock.calls).toStrictEqual([
			['database', { user: 'u-1', session: 'session-1' }, ['u-1']],
		]);

		expect(verifyPassword).not.toHaveBeenCalled();

		expect(response.locals).toStrictEqual({
			payload: { data: { secret: 'S3CR3T', otpauth_url: 'otpauth://x' } },
		});
	});

	test('generates no secret without a password nor a fresh proof', async () => {
		vi.mocked(refuseStaleReauthentication)
			.mockRejectedValueOnce(new ReauthenticationRequiredError());

		const next = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/generate/' && l.route.methods.post;
		})!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1', session: 'session-1' },
				body: {},
				schema: {},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new ReauthenticationRequiredError());
		expect(generateTFA).not.toHaveBeenCalled();
	});

	test('still takes the password', async () => {
		const next = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/generate/' && l.route.methods.post;
		})!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1', session: 'session-1' },
				body: { password: '0ld-pass' },
				schema: {},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(verifyPassword.mock.calls).toStrictEqual([['u-1', '0ld-pass']]);
		expect(refuseStaleReauthentication).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledWith();
	});
});

describe('users controller POST /me/identities', () => {
	beforeEach(() => vi.clearAllMocks());

	test('adds an email identity to the session account', async () => {
		addEmailIdentity.mockResolvedValue('identity-3');

		readIdentity.mockResolvedValueOnce({
			id: 'identity-3',
			kind: 'email',
			value: 'ada@example.com',
			verified: false,
			primary: false,
		});

		const next = vi.fn();
		const res = { locals: {} as Record<string, unknown> };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				body: { kind: 'email', value: 'ada@example.com' },
			} as any,
			res as any,
			next,
		);

		expect(addEmailIdentity)
			.toHaveBeenCalledWith('u-1', 'ada@example.com', null);

		expect(readIdentity).toHaveBeenCalledWith('identity-3');

		expect(res.locals).toStrictEqual({
			payload: {
				data: {
					id: 'identity-3',
					kind: 'email',
					value: 'ada@example.com',
					verified: false,
					primary: false,
				},
			},
		});

		expect(next).toHaveBeenCalledWith();
	});

	test('answers the id of an identity the user may not read', async () => {
		addEmailIdentity.mockResolvedValue('identity-4');
		readIdentity.mockRejectedValueOnce(new ForbiddenError());

		const next = vi.fn();
		const res = { locals: {} as Record<string, unknown> };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				body: { kind: 'email', value: 'ada@example.com' },
			} as any,
			res as any,
			next,
		);

		expect(res.locals).toStrictEqual({
			payload: { data: { id: 'identity-4' } },
		});

		expect(next).toHaveBeenCalledWith();
	});

	test('passes the verification_url of the body (point 132 A)', async () => {
		addEmailIdentity.mockResolvedValue('identity-5');
		readIdentity.mockResolvedValueOnce({ id: 'identity-5' });
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				body: {
					kind: 'email',
					value: 'ada@example.com',
					verification_url: 'https://app.example.com/verify-identity',
				},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(addEmailIdentity).toHaveBeenCalledWith(
			'u-1',
			'ada@example.com',
			'https://app.example.com/verify-identity',
		);

		expect(next).toHaveBeenCalledWith();
	});

	test('refuses an address that is not an email', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				body: { kind: 'email', value: 'ada' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidPayloadError({
			reason: '"value" must be a valid email',
		}));

		expect(addEmailIdentity).not.toHaveBeenCalled();
	});

	test('refuses a password, which PATCH /users/me sets (point 14 B)', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				body: {
					kind: 'email',
					value: 'ada@example.com',
					password: 'first-password',
				},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidPayloadError({
			reason: 'An identity takes no password: PATCH /users/me sets it',
		}));

		expect(addEmailIdentity).not.toHaveBeenCalled();
	});

	test('refuses a request without a session user', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: null },
				schema: {},
				body: { kind: 'email', value: 'ada@example.com' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(addEmailIdentity).not.toHaveBeenCalled();
	});
});

describe('users controller PATCH /me/identities/:identity', () => {
	beforeEach(() => vi.clearAllMocks());

	test('updates the identity of the session account', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities/:identity'
				&& l.route.methods.patch === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				params: { identity: 'identity-2' },
				body: { primary: true },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(updateAccountIdentity).toHaveBeenCalledWith(
			'u-1',
			'identity-2',
			{ primary: true },
		);

		expect(next).toHaveBeenCalledWith();
	});

	test('refuses a request without a session user', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities/:identity'
				&& l.route.methods.patch === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: null },
				schema: {},
				params: { identity: 'identity-2' },
				body: { primary: true },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(updateAccountIdentity).not.toHaveBeenCalled();
	});
});

describe('users controller provider identity routers', () => {
	test.each([
		['/me/identities/github', 'oauth2 github link'],
		['/register/github', 'oauth2 github register'],
		['/me/identities/okta', 'openid okta link'],
		['/register/okta', 'openid okta register'],
		['/me/identities/ldap', 'ldap ldap link'],
		['/register/ldap', 'ldap ldap register'],
		['/me/identities/saml', 'saml saml link'],
		['/register/saml', 'saml saml register'],
	])('mounts at %s the router of %s', (mountPath, routedBy) => {
		const layer = router.stack.find((l: any) => {
			return l.handle.routedBy !== undefined && l.match(mountPath);
		});

		expect((layer?.handle as any)?.routedBy).toBe(routedBy);
	});

	// #782: every request that can create an account spends one budget per IP
	test('spends the registration budget on post /register/ldap', () => {
		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/register/ldap' && l.route.methods.post;
		});

		expect(layer?.route?.stack[0]?.handle).toBe(checkRegistrationRateLimit);
	});

	// Ruling 68 A: the browser lands on a callback, so past the budget it gets
	// the login page instead of a JSON 429
	test.each(['/register/github/callback', '/register/okta/callback'])(
		'spends the registration budget on get %s, redirecting past it',
		(routePath) => {
			const layer = router.stack.find((l: any) => {
				return l.route?.path === routePath && l.route.methods.get;
			});

			expect(layer?.route?.stack[0]?.handle)
				.toBe(checkRegistrationCallbackLimit);
		},
	);
});

describe('users controller identity verification (point 20 A)', () => {
	beforeEach(() => vi.clearAllMocks());

	test('mails the token of a session account identity', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities/:identity/verify'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				params: { identity: 'identity-3' },
			} as any,
			{} as any,
			next,
		);

		expect(requestIdentityVerification)
			.toHaveBeenCalledWith('u-1', 'identity-3', null);

		expect(next).toHaveBeenCalledWith();
	});

	test('passes the verification_url of the body (point 132 A)', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities/:identity/verify'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				params: { identity: 'identity-3' },
				body: {
					verification_url: 'https://app.example.com/verify-identity',
				},
			} as any,
			{} as any,
			next,
		);

		expect(requestIdentityVerification).toHaveBeenCalledWith(
			'u-1',
			'identity-3',
			'https://app.example.com/verify-identity',
		);

		expect(next).toHaveBeenCalledWith();
	});

	test('refuses a verification_url that is no URL (point 132 A)', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities/:identity/verify'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				params: { identity: 'identity-3' },
				body: { verification_url: 'not a url' },
			} as any,
			{} as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidPayloadError({
			reason: '"verification_url" must be a valid uri',
		}));

		expect(requestIdentityVerification).not.toHaveBeenCalled();
	});

	test('refuses a mail without a session', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/identities/:identity/verify'
				&& l.route.methods.post === true;
		});

		await layer!.route!.stack[0]!.handle(
			{
				accountability: null,
				schema: {},
				params: { identity: 'identity-3' },
			} as any,
			{} as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(requestIdentityVerification).not.toHaveBeenCalled();
	});

	test('verifies the identity of the token sent back', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/identities/verify-email'
				&& l.route.methods.get === true;
		});

		await layer!.route!.stack[0]!.handle(
			{ schema: {}, query: { token: 'verify-token' } } as any,
			{} as any,
			next,
		);

		expect(verifyEmailIdentity).toHaveBeenCalledWith('verify-token');
		expect(next).toHaveBeenCalledWith();
	});
});
