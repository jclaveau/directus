import {
	ForbiddenError,
	InvalidCredentialsError,
	InvalidPayloadError,
	InvalidQueryError,
	ReauthenticationRequiredError,
} from '@directus/errors';
import { oneLine } from '@directus/utils';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
	refuseAddressProofOfOtherBrowser,
} from '../auth/utils/address-proof-cookie.js';

const updateOne = vi.fn();
const readOne = vi.fn();
const registerUser = vi.fn();
const removeAccountIdentity = vi.fn();
const mailAddressVerification = vi.fn();
const takeBackUnverifiedAddress = vi.fn();
const verifyAddress = vi.fn();
const verifyProvenAddress = vi.fn();
const registerProvenAddress = vi.fn();
const updateAccountEmail = vi.fn();
const removeAccountEmail = vi.fn();

vi.mock('../services/users.js', () => {
	return {
		UsersService: vi.fn(function () {
			return {
				updateOne,
				readOne,
				registerUser,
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

vi.mock('../services/user-identities.js', () => {
	return {
		UserIdentitiesService: vi.fn(function () {
			return { removeAccountIdentity };
		}),
	};
});

vi.mock('../services/address-proofs.js', () => {
	return {
		AddressProofsService: vi.fn(function () {
			return {
				mailAddressVerification,
				takeBackUnverifiedAddress,
				verifyAddress,
				verifyProvenAddress,
				registerProvenAddress,
			};
		}),
	};
});

vi.mock('../services/user-emails.js', () => {
	return {
		UserEmailsService: vi.fn(function () {
			return { updateAccountEmail, removeAccountEmail };
		}),
	};
});

vi.mock('../services/authentication.js', () => ({ AuthenticationService: vi.fn() }));

vi.mock('../auth/utils/address-proof-cookie.js', () => {
	return { refuseAddressProofOfOtherBrowser: vi.fn() };
});

vi.mock('../services/meta.js', () => ({ MetaService: vi.fn() }));
const generateTFA = vi.fn();
const enableTFA = vi.fn();
const verifyPasswordAndOtp = vi.fn();
const verifyPassword = vi.fn();

vi.mock('../services/tfa.js', () => {
	return {
		TFAService: vi.fn(function () {
			return { generateTFA, enableTFA };
		}),
	};
});

vi.mock('../database/index.js', () => ({ default: vi.fn(() => 'database') }));

vi.mock('../auth/utils/reauthentication.js', () => {
	return { refuseStaleReauthentication: vi.fn() };
});

vi.mock('../middleware/respond.js', () => ({ respond: vi.fn() }));

const listAddressProvingProviders = vi.fn();

vi.mock('../auth/utils/mail-domain.js', () => {
	return {
		listAddressProvingProviders: (address: string) => {
			return listAddressProvingProviders(address);
		},
	};
});

vi.mock('../middleware/rate-limiter-auth.js', () => ({ default: vi.fn() }));

vi.mock('../middleware/rate-limiter-registration.js', () => {
	return { default: vi.fn(), checkRegistrationCallbackLimit: vi.fn() };
});

const scopedCachePurgeEnabled = vi.fn();

vi.mock('../scoped-cache/index.js', () => {
	return { scopedCachePurgeEnabled: () => scopedCachePurgeEnabled() };
});

const { default: router, mountLinkAndRegisterRouters } = await import('./users.js');
const { AddressProofsService } = await import('../services/address-proofs.js');
const { AuthenticationService } = await import('../services/authentication.js');
const { UserEmailsService } = await import('../services/user-emails.js');
const { UsersService } = await import('../services/users.js');

const { default: checkAuthRateLimit } = await import(
	'../middleware/rate-limiter-auth.js'
);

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

describe('users controller GET /me', () => {
	beforeEach(() => vi.clearAllMocks());

	test('refuses a field the session user may not read, naming it', async () => {
		const fieldRefusal = new ForbiddenError({
			reason: oneLine`
				You don't have permission to access field "tfa_secret" in collection
				"directus_users" or it does not exist. Queried in root.
			`,
		});

		readOne.mockRejectedValue(fieldRefusal);
		const next = vi.fn();
		const res = { locals: {} };

		await router.stack.find((l: any) => {
			return l.route?.path === '/me' && l.route.methods.get === true;
		})!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				sanitizedQuery: { fields: ['id', 'first_name', 'tfa_secret'] },
			} as any,
			res as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(fieldRefusal);
		expect(res.locals).toEqual({});
	});

	test(oneLine`
		answers the id to a user who may read nothing of directus_users
	`, async () => {
		readOne.mockRejectedValue(new ForbiddenError());
		const next = vi.fn();
		const res = { locals: {} };

		await router.stack.find((l: any) => {
			return l.route?.path === '/me' && l.route.methods.get === true;
		})!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				sanitizedQuery: { fields: ['id'] },
			} as any,
			res as any,
			next,
		);

		expect(res.locals).toEqual({ payload: { data: { id: 'u-1' } } });
		expect(next).toHaveBeenCalledWith();
	});

	test(oneLine`
		answers the id to a bare * read of a user who may read nothing
	`, async () => {
		readOne.mockRejectedValue(new ForbiddenError());
		const next = vi.fn();
		const res = { locals: {} };

		await router.stack.find((l: any) => {
			return l.route?.path === '/me' && l.route.methods.get === true;
		})!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				sanitizedQuery: { fields: ['*'] },
			} as any,
			res as any,
			next,
		);

		expect(res.locals).toEqual({ payload: { data: { id: 'u-1' } } });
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
			return { verifyPasswordAndOtp } as any;
		});

		generateTFA.mockResolvedValue({ url: 'otpauth://x', secret: 'S3CR3T' });
	});

	test('takes a fresh proof in place of a password', async () => {
		const next = vi.fn();
		const response = { locals: {} };

		// as any: request and response stubs carry only what the handler reads
		await router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/generate/' && l.route.methods.post;
		})!.route!.stack[1]!.handle(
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

		expect(verifyPasswordAndOtp).not.toHaveBeenCalled();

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
		})!.route!.stack[1]!.handle(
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
		})!.route!.stack[1]!.handle(
			{
				accountability: { user: 'u-1', session: 'session-1' },
				body: { password: '0ld-pass' },
				schema: {},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(verifyPasswordAndOtp.mock.calls).toStrictEqual([
			['u-1', '0ld-pass', undefined],
		]);

		expect(refuseStaleReauthentication).not.toHaveBeenCalled();
		expect(next).toHaveBeenCalledWith();
	});

	test('passes the OTP on beside the password (453 A)', async () => {
		const next = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/generate/' && l.route.methods.post;
		})!.route!.stack[1]!.handle(
			{
				accountability: { user: 'u-1', session: 'session-1' },
				body: { password: '0ld-pass', otp: '654321' },
				schema: {},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(verifyPasswordAndOtp.mock.calls).toStrictEqual([
			['u-1', '0ld-pass', '654321'],
		]);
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

describe('users controller POST /me/emails (179.1 A)', () => {
	beforeEach(() => vi.clearAllMocks());

	test('mails a link to the address, for the session account', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: { address: 'ada@example.com' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(vi.mocked(AddressProofsService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(mailAddressVerification.mock.calls).toStrictEqual([
			['u-1', 'ada@example.com', null],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('passes the verification_url of the body (point 132 A)', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: {
					address: 'ada@example.com',
					verification_url: 'https://app.example.com/verify',
				},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(mailAddressVerification.mock.calls).toStrictEqual([
			['u-1', 'ada@example.com', 'https://app.example.com/verify'],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('refuses an address that is not an email', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: { address: 'ada' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"address" must be a valid email',
		})]]);

		expect(mailAddressVerification).not.toHaveBeenCalled();
	});

	test('refuses a request without a body', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"address" is required',
		})]]);

		expect(mailAddressVerification).not.toHaveBeenCalled();
	});

	test('refuses a verification_url that is no URL (point 132 A)', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: { address: 'ada@example.com', verification_url: 'not a url' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"verification_url" must be a valid uri',
		})]]);

		expect(mailAddressVerification).not.toHaveBeenCalled();
	});

	test('refuses a verified flag, which only the mailed link sets', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: { address: 'ada@example.com', verified: true },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"verified" is not allowed',
		})]]);

		expect(mailAddressVerification).not.toHaveBeenCalled();
	});

	test('refuses a request without a session user', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: null },
				schema: { collections: {}, relations: [] },
				body: { address: 'ada@example.com' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidCredentialsError()]]);
		expect(mailAddressVerification).not.toHaveBeenCalled();
	});
});

describe('users controller GET /me/emails/proving-providers (225 B)', () => {
	beforeEach(() => vi.clearAllMocks());

	test('lists the providers proving the address', async () => {
		listAddressProvingProviders.mockResolvedValueOnce(['google']);
		const next = vi.fn();
		const response = { locals: {} };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/proving-providers';
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				query: { address: 'ada@school.fr' },
			} as any,
			response as any,
			next,
		);

		expect(listAddressProvingProviders.mock.calls).toStrictEqual([
			['ada@school.fr'],
		]);

		// The cache key holds no address: a stored answer would serve them all
		expect(response.locals).toStrictEqual({
			cache: false,
			payload: { data: ['google'] },
		});

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('refuses a query without an address', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/proving-providers';
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{ accountability: { user: 'u-1' }, query: {} } as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"address" is required',
		})]]);

		expect(listAddressProvingProviders).not.toHaveBeenCalled();
	});

	test('refuses a request without a session user', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/proving-providers';
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: null },
				query: { address: 'ada@school.fr' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidCredentialsError()]]);
		expect(listAddressProvingProviders).not.toHaveBeenCalled();
	});
});

describe('users controller POST /me/emails/take-back-unverified (173.1 A)', () => {
	beforeEach(() => vi.clearAllMocks());

	test('takes the proven address back to the session account', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/take-back-unverified'
				&& l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: { proof: 'proof-token' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(vi.mocked(AddressProofsService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(takeBackUnverifiedAddress.mock.calls).toStrictEqual([
			['proof-token'],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('refuses a body without the proof token', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/take-back-unverified'
				&& l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: {},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"proof" is required',
		})]]);

		expect(takeBackUnverifiedAddress).not.toHaveBeenCalled();
	});

	test('refuses a request without a session user', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/take-back-unverified'
				&& l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: null },
				schema: { collections: {}, relations: [] },
				body: { proof: 'proof-token' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidCredentialsError()]]);
		expect(takeBackUnverifiedAddress).not.toHaveBeenCalled();
	});
});

describe('users controller PATCH /me/emails/:email', () => {
	beforeEach(() => vi.clearAllMocks());

	test('updates the address of the session account', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/:email' && l.route.methods.patch;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				params: { email: 'email-2' },
				body: { contact: true },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(vi.mocked(UserEmailsService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(updateAccountEmail.mock.calls).toStrictEqual([
			['u-1', 'email-2', { contact: true }],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('gives the service an empty patch for a request without a body', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/:email' && l.route.methods.patch;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				params: { email: 'email-2' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(updateAccountEmail.mock.calls).toStrictEqual([
			['u-1', 'email-2', {}],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('refuses a request without a session user', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/:email' && l.route.methods.patch;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: null },
				schema: { collections: {}, relations: [] },
				params: { email: 'email-2' },
				body: { contact: true },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidCredentialsError()]]);
		expect(updateAccountEmail).not.toHaveBeenCalled();
	});
});

describe('users controller DELETE /me/emails/:email', () => {
	beforeEach(() => vi.clearAllMocks());

	test('removes the address from the session account', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/:email' && l.route.methods.delete;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				params: { email: 'email-2' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(vi.mocked(UserEmailsService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(removeAccountEmail.mock.calls).toStrictEqual([
			['u-1', 'email-2'],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('refuses a request without a session user', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/emails/:email' && l.route.methods.delete;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: null },
				schema: { collections: {}, relations: [] },
				params: { email: 'email-2' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidCredentialsError()]]);
		expect(removeAccountEmail).not.toHaveBeenCalled();
	});
});

describe('users controller POST /me/tfa/enable (313 A)', () => {
	beforeEach(() => {
		vi.clearAllMocks();

		vi.mocked(AuthenticationService).mockImplementation(function () {
			return { verifyPasswordAndOtp, verifyPassword } as any;
		});
	});

	test('spends the login budget first', () => {
		expect(router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/enable/' && l.route.methods.post;
		})!.route!.stack[0]!.handle).toBe(checkAuthRateLimit);
	});

	test('enables nothing without a password nor a fresh proof', async () => {
		vi.mocked(refuseStaleReauthentication)
			.mockRejectedValueOnce(new ReauthenticationRequiredError());

		const next = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/enable/' && l.route.methods.post;
		})!.route!.stack.at(-2)!.handle(
			{
				accountability: { user: 'u-1', session: 'session-1' },
				body: { secret: 'S3CR3T', otp: '123456' },
				schema: {},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([
			[new ReauthenticationRequiredError()],
		]);

		expect(vi.mocked(refuseStaleReauthentication).mock.calls).toStrictEqual([
			['database', { user: 'u-1', session: 'session-1' }, ['u-1']],
		]);

		expect(enableTFA).not.toHaveBeenCalled();
	});

	test('enables nothing on a wrong password', async () => {
		verifyPassword.mockRejectedValueOnce(new InvalidCredentialsError());

		const next = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/enable/' && l.route.methods.post;
		})!.route!.stack.at(-2)!.handle(
			{
				accountability: { user: 'u-1', session: 'session-1' },
				body: { secret: 'S3CR3T', otp: '123456', password: 'guess' },
				schema: {},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidCredentialsError()]]);

		expect(verifyPassword.mock.calls).toStrictEqual([['u-1', 'guess']]);

		expect(enableTFA).not.toHaveBeenCalled();
	});

	test('checks the password alone (465 A)', async () => {
		const next = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/enable/' && l.route.methods.post;
		})!.route!.stack.at(-2)!.handle(
			{
				accountability: { user: 'u-1', session: 'session-1' },
				body: { secret: 'S3CR3T', otp: '123456', password: '0ld-pass' },
				schema: {},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(verifyPassword.mock.calls).toStrictEqual([['u-1', '0ld-pass']]);
		expect(verifyPasswordAndOtp).not.toHaveBeenCalled();
		expect(refuseStaleReauthentication).not.toHaveBeenCalled();

		expect(enableTFA.mock.calls).toStrictEqual([
			['u-1', '123456', 'S3CR3T'],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});
});

describe('users controller POST /me/tfa/generate (11 A)', () => {
	test('spends the login budget first', () => {
		expect(router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/generate/' && l.route.methods.post;
		})!.route!.stack[0]!.handle).toBe(checkAuthRateLimit);
	});
});

describe('users controller POST /me/tfa/disable (199 A)', () => {
	test('spends the login budget first', () => {
		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/me/tfa/disable' && l.route.methods.post;
		});

		expect(layer!.route!.stack[0]!.handle).toBe(checkAuthRateLimit);
	});
});

describe('users controller POST /emails/verify (185 A)', () => {
	beforeEach(() => vi.clearAllMocks());

	test('spends the login budget first', () => {
		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/emails/verify' && l.route.methods.post;
		});

		expect(layer!.route!.stack[0]!.handle).toBe(checkAuthRateLimit);
	});

	test('verifies the address of the token for a session', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/emails/verify' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: { token: 'mailed-token' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(vi.mocked(AddressProofsService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(verifyAddress.mock.calls).toStrictEqual([
			['mailed-token', null, undefined],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('verifies the address of the token for the password', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/emails/verify' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: null },
				schema: { collections: {}, relations: [] },
				body: { token: 'mailed-token', password: 'pass-1', otp: '123456' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(verifyAddress.mock.calls).toStrictEqual([
			['mailed-token', 'pass-1', '123456'],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('refuses a body without the token', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/emails/verify' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: null },
				schema: { collections: {}, relations: [] },
				body: { password: 'pass-1' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"token" is required',
		})]]);

		expect(verifyAddress).not.toHaveBeenCalled();
	});
});

describe('users controller POST /emails/verify-proven (173.1 A)', () => {
	beforeEach(() => vi.clearAllMocks());

	test('spends the login budget first', () => {
		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/emails/verify-proven' && l.route.methods.post;
		});

		expect(layer!.route!.stack[0]!.handle).toBe(checkAuthRateLimit);
	});

	test('claims the proven address with the session', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/emails/verify-proven' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: { proof: 'proof-token' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(vi.mocked(AddressProofsService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(vi.mocked(refuseAddressProofOfOtherBrowser).mock.calls).toStrictEqual([[
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				body: { proof: 'proof-token' },
			},
			'proof-token',
		]]);

		expect(verifyProvenAddress.mock.calls).toStrictEqual([
			['proof-token', null, undefined],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	// 452 A: the browser the SSO login minted the proof in spends it
	test('refuses a proof opened in another browser', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/emails/verify-proven' && l.route.methods.post;
		});

		vi.mocked(refuseAddressProofOfOtherBrowser).mockImplementationOnce(() => {
			throw new ForbiddenError({ reason: 'Another browser' });
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: null },
				schema: { collections: {}, relations: [] },
				body: { proof: 'proof-token', password: 'pass-1' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[
			new ForbiddenError({ reason: 'Another browser' }),
		]]);

		expect(verifyProvenAddress).not.toHaveBeenCalled();
	});

	test('claims the proven address with the password', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/emails/verify-proven' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: null },
				schema: { collections: {}, relations: [] },
				body: { proof: 'proof-token', password: 'pass-1', otp: '123456' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(verifyProvenAddress.mock.calls).toStrictEqual([
			['proof-token', 'pass-1', '123456'],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('refuses a body without the proof token', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/emails/verify-proven' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: null },
				schema: { collections: {}, relations: [] },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"proof" is required',
		})]]);

		expect(verifyProvenAddress).not.toHaveBeenCalled();
	});
});

describe('users controller POST /:pk/emails (186)', () => {
	beforeEach(() => vi.clearAllMocks());

	test('mails a link to the address an admin adds', async () => {
		readOne.mockResolvedValueOnce({ id: 'u-2' });
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/:pk/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'admin-1', admin: true },
				schema: { collections: {}, relations: [] },
				params: { pk: 'u-2' },
				body: { address: 'ada@example.com' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(vi.mocked(UsersService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'admin-1', admin: true },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(readOne.mock.calls).toStrictEqual([
			['u-2', { fields: ['id'] }],
		]);

		expect(vi.mocked(AddressProofsService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'admin-1', admin: true },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(mailAddressVerification.mock.calls).toStrictEqual([
			['u-2', 'ada@example.com', null],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('passes the verification_url of the body (point 132 A)', async () => {
		readOne.mockResolvedValueOnce({ id: 'u-2' });
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/:pk/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'admin-1', admin: true },
				schema: { collections: {}, relations: [] },
				params: { pk: 'u-2' },
				body: {
					address: 'ada@example.com',
					verification_url: 'https://app.example.com/verify',
				},
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(mailAddressVerification.mock.calls).toStrictEqual([
			['u-2', 'ada@example.com', 'https://app.example.com/verify'],
		]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('mails nothing for an unknown account', async () => {
		readOne.mockRejectedValueOnce(new ForbiddenError());
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/:pk/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'admin-1', admin: true },
				schema: { collections: {}, relations: [] },
				params: { pk: 'u-2' },
				body: { address: 'ada@example.com' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new ForbiddenError()]]);
		expect(mailAddressVerification).not.toHaveBeenCalled();
	});

	test('refuses an address that is not an email', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/:pk/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'admin-1', admin: true },
				schema: { collections: {}, relations: [] },
				params: { pk: 'u-2' },
				body: { address: 'ada' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"address" must be a valid email',
		})]]);

		expect(mailAddressVerification).not.toHaveBeenCalled();
		expect(readOne).not.toHaveBeenCalled();
	});

	test('refuses a session that is no admin', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/:pk/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-2', admin: false },
				schema: { collections: {}, relations: [] },
				params: { pk: 'u-2' },
				body: { address: 'ada@example.com' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new ForbiddenError()]]);
		expect(mailAddressVerification).not.toHaveBeenCalled();
	});

	test('refuses a request without accountability', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/:pk/emails' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: null,
				schema: { collections: {}, relations: [] },
				params: { pk: 'u-2' },
				body: { address: 'ada@example.com' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new ForbiddenError()]]);
		expect(mailAddressVerification).not.toHaveBeenCalled();
	});
});

describe('users controller POST /register/email (302 B)', () => {
	beforeEach(() => vi.clearAllMocks());

	test('registers the address with the ip of the request', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/register/email' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				ip: '203.0.113.7',
				body: { email: 'ada@example.com', password: 'pass-1' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(registerUser.mock.calls).toStrictEqual([[
			{ email: 'ada@example.com', password: 'pass-1' },
			'203.0.113.7',
		]]);

		expect(next.mock.calls).toStrictEqual([[]]);
	});
});

describe('users controller POST /register/proven-address (173.1 A, 187 A)', () => {
	beforeEach(() => vi.clearAllMocks());

	test('spends the registration budget first', () => {
		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/register/proven-address' && l.route.methods.post;
		});

		expect(layer!.route!.stack[0]!.handle).toBe(checkRegistrationRateLimit);
	});

	test('creates the account of the proven address, whoever asks', async () => {
		registerProvenAddress.mockResolvedValueOnce('u-9');
		const next = vi.fn();
		const response = { locals: {} };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/register/proven-address' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				ip: '203.0.113.7',
				body: { proof: 'proof-token' },
			} as any,
			response as any,
			next,
		);

		expect(vi.mocked(AddressProofsService).mock.calls).toStrictEqual([
			[{
				accountability: null,
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(registerProvenAddress.mock.calls).toStrictEqual([
			['proof-token', null, '203.0.113.7'],
		]);

		expect(response.locals).toStrictEqual({
			payload: { data: { id: 'u-9' } },
		});

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('gives the new account the password of the body', async () => {
		registerProvenAddress.mockResolvedValueOnce('u-9');
		const next = vi.fn();
		const response = { locals: {} };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/register/proven-address' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: null,
				schema: { collections: {}, relations: [] },
				ip: '203.0.113.7',
				body: { proof: 'proof-token', password: 'pass-1' },
			} as any,
			response as any,
			next,
		);

		expect(registerProvenAddress.mock.calls).toStrictEqual([
			['proof-token', 'pass-1', '203.0.113.7'],
		]);

		expect(response.locals).toStrictEqual({
			payload: { data: { id: 'u-9' } },
		});

		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test('refuses a body without the proof token', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/register/proven-address' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: null,
				schema: { collections: {}, relations: [] },
				body: { password: 'pass-1' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"proof" is required',
		})]]);

		expect(registerProvenAddress).not.toHaveBeenCalled();
	});

	test('refuses a proof opened in another browser (463 A)', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/register/proven-address' && l.route.methods.post;
		});

		vi.mocked(refuseAddressProofOfOtherBrowser).mockImplementationOnce(() => {
			throw new ForbiddenError({ reason: 'Another browser' });
		});

		const proofRequest = {
			accountability: null,
			schema: { collections: {}, relations: [] },
			body: { proof: 'proof-token', password: 'pass-1' },
		};

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			proofRequest as any,
			{ locals: {} } as any,
			next,
		);

		expect(vi.mocked(refuseAddressProofOfOtherBrowser).mock.calls)
			.toStrictEqual([[proofRequest, 'proof-token']]);

		expect(next.mock.calls).toStrictEqual([[
			new ForbiddenError({ reason: 'Another browser' }),
		]]);

		expect(registerProvenAddress).not.toHaveBeenCalled();
	});

	test('refuses an OTP, a new account holding no TFA (462 A)', async () => {
		const next = vi.fn();

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/register/proven-address' && l.route.methods.post;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: null,
				schema: { collections: {}, relations: [] },
				body: { proof: 'proof-token', password: 'pass-1', otp: '123456' },
			} as any,
			{ locals: {} } as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new InvalidPayloadError({
			reason: '"otp" is not allowed',
		})]]);

		expect(registerProvenAddress).not.toHaveBeenCalled();
	});
});
