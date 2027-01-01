import {
	InvalidAuthProviderConfigError,
	InvalidCredentialsError,
	InvalidProviderError,
	InvalidTokenError,
	ServiceUnavailableError,
} from '@directus/errors';
import type {
	AuthProtocolContext,
	SsoAuthProtocolInstance,
} from '@directus/extensions-sdk/scalabus';
import { errors } from 'openid-client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createOAuth2AuthProtocol } from './oauth2-protocol.js';

const mockedDeps = vi.hoisted(() => {
	return {
		issuerMetadata: vi.fn(),
		clientMetadata: vi.fn(),
		authorizationUrl: vi.fn(() => 'https://idp.example.com/authorize?x'),
		oauthCallback: vi.fn(async () => {
			return { access_token: 'access', refresh_token: 'refresh' };
		}),
		userinfo: vi.fn(async () => {
			return {
				login: 'Ada',
				email: 'ada@example.com',
				groups: [],
				verified: true,
			} as Record<string, unknown>;
		}),
		clientRefresh: vi.fn(),
	};
});

vi.mock('openid-client', () => {
	class OPError extends Error {
		constructor(public error: string, public error_description: string) {
			super(error);
		}
	}

	class RPError extends Error {}

	return {
		Issuer: function (issuerMetadata: unknown) {
			mockedDeps.issuerMetadata(issuerMetadata);

			return {
				Client: function (clientMetadata: unknown) {
					mockedDeps.clientMetadata(clientMetadata);

					return {
						authorizationUrl: mockedDeps.authorizationUrl,
						oauthCallback: mockedDeps.oauthCallback,
						userinfo: mockedDeps.userinfo,
						refresh: mockedDeps.clientRefresh,
					};
				},
			};
		},
		generators: {
			codeVerifier: () => 'generated-verifier',
			codeChallenge: () => 'challenge',
		},
		errors: { OPError, RPError },
	};
});

class FakePasswordAuthProtocol {
	knex: unknown;
	schema: unknown;
	identityKind: string;

	constructor(
		options: { knex: unknown; schema: unknown },
		config: Record<string, any>,
	) {
		this.knex = options.knex;
		this.schema = options.schema;
		this.identityKind = config['provider'];
	}
}

const fakeLogger = { warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

const fakeKit = {
	PasswordAuthProtocol: FakePasswordAuthProtocol,
	FLOW_PURPOSES: [
		'login',
		'link',
		'register',
	],
	getConfigFromEnv: vi.fn(() => ({})),
	toCallbackUrl: vi.fn((providerName: string, flowPurpose: string) => {
		return `http://localhost:8055/${flowPurpose}/${providerName}/callback`;
	}),
	resolveSsoIdentity: vi.fn(async () => ({ id: 'identity-1' })),
	updateIdentityAuthData: vi.fn(),
};

const { protocolClass: OAuth2AuthProtocol } = createOAuth2AuthProtocol({
	auth: fakeKit,
	logger: fakeLogger,
} as unknown as AuthProtocolContext);

const providerOptions = {
	knex: 'knex-handle',
	schema: 'schema-handle',
} as any;

afterEach(() => {
	vi.resetAllMocks();
});

describe('OAuth2AuthProtocol constructor', () => {
	test('refuses a config missing a client secret', () => {
		expect(() => {
			return new OAuth2AuthProtocol(providerOptions, {
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
			});
		}).toThrow(new InvalidAuthProviderConfigError({ provider: 'github' }));

		expect(fakeLogger.error).toHaveBeenCalledExactlyOnceWith(
			'[oauth2:github] Invalid provider config',
		);
	});

	test('refuses a role mapping read as an array', () => {
		expect(() => {
			return new OAuth2AuthProtocol(providerOptions, {
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				roleMapping: ['staff'],
			});
		}).toThrow(new InvalidProviderError());

		expect(fakeLogger.error).toHaveBeenCalledExactlyOnceWith(
			'[oauth2:github] Expected a JSON-Object as role mapping, got an Array'
			+ ' instead. Make sure you declare the variable with \'json:\' prefix.',
		);
	});

	test('builds the client of every flow purpose', () => {
		fakeKit.getConfigFromEnv.mockReturnValue({ timeout: 5000 });

		const oauth2Provider = new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		});

		expect(oauth2Provider).toMatchObject({
			knex: 'knex-handle',
			schema: 'schema-handle',
			identityKind: 'github',
		});

		expect(fakeKit.getConfigFromEnv).toHaveBeenCalledExactlyOnceWith(
			'AUTH_GITHUB_CLIENT_',
			{
				omitKey: [
					'AUTH_GITHUB_CLIENT_ID',
					'AUTH_GITHUB_CLIENT_SECRET',
				],
				type: 'underscore',
			},
		);

		expect(mockedDeps.issuerMetadata).toHaveBeenCalledExactlyOnceWith({
			authorization_endpoint: 'https://idp.example.com/authorize',
			token_endpoint: 'https://idp.example.com/token',
			userinfo_endpoint: 'https://idp.example.com/profile',
			issuer: 'github',
		});

		expect(mockedDeps.clientMetadata).toHaveBeenCalledExactlyOnceWith({
			client_id: 'client-id',
			client_secret: 'client-secret',
			redirect_uris: [
				'http://localhost:8055/login/github/callback',
				'http://localhost:8055/link/github/callback',
				'http://localhost:8055/register/github/callback',
			],
			response_types: ['code'],
			timeout: 5000,
		});
	});
});

describe('OAuth2AuthProtocol generateAuthUrl', () => {
	test('generates the code verifier', () => {
		expect((new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}) as SsoAuthProtocolInstance).generateCodeVerifier())
			.toBe('generated-verifier');
	});

	test.each([
		{
			purpose: 'login',
			reprompt: false,
			prompt: undefined,
			redirectUri: 'http://localhost:8055/login/github/callback',
		},
		{
			purpose: 'login',
			reprompt: true,
			prompt: 'consent',
			redirectUri: 'http://localhost:8055/login/github/callback',
		},
		{
			purpose: 'link',
			reprompt: true,
			prompt: 'login',
			redirectUri: 'http://localhost:8055/link/github/callback',
		},
		{
			purpose: 'register',
			reprompt: false,
			prompt: undefined,
			redirectUri: 'http://localhost:8055/register/github/callback',
		},
		{
			purpose: 'reauthenticate',
			reprompt: false,
			prompt: 'login',
			redirectUri: 'http://localhost:8055/reauthenticate/github/callback',
		},
	] as const)('a $purpose flow, reprompt $reprompt, asks prompt $prompt', ({
		purpose,
		reprompt,
		prompt,
		redirectUri,
	}) => {
		const authUrl = (new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}) as SsoAuthProtocolInstance).generateAuthUrl('verifier', reprompt, purpose);

		expect(authUrl).toBe('https://idp.example.com/authorize?x');

		expect(mockedDeps.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'email',
			access_type: 'offline',
			prompt,
			redirect_uri: redirectUri,
			code_challenge: 'challenge',
			code_challenge_method: 'S256',
			state: 'challenge',
		});
	});

	test('a prompt none login asks no screen of the login hint (92 A)', () => {
		(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}) as SsoAuthProtocolInstance)
			.generateAuthUrl('verifier', 'none', 'login', 'ana@x.io');

		expect(mockedDeps.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'email',
			access_type: 'offline',
			prompt: 'none',
			login_hint: 'ana@x.io',
			redirect_uri: 'http://localhost:8055/login/github/callback',
			code_challenge: 'challenge',
			code_challenge_method: 'S256',
			state: 'challenge',
		});
	});

	test.each([
		{ purpose: 'login', prompt: 'none' },
		{ purpose: 'link', prompt: 'login' },
	] as const)('a $purpose flow under a params prompt asks $prompt (point 14 A)', ({
		purpose,
		prompt,
	}) => {
		(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			params: { prompt: 'none' },
		}) as SsoAuthProtocolInstance).generateAuthUrl('verifier', false, purpose);

		expect(mockedDeps.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'email',
			access_type: 'offline',
			prompt,
			redirect_uri: `http://localhost:8055/${purpose}/github/callback`,
			code_challenge: 'challenge',
			code_challenge_method: 'S256',
			state: 'challenge',
		});
	});

	test.each([
		{ startPrompt: false, prompt: 'select_account' },
		{ startPrompt: 'none', prompt: 'none' },
		{ startPrompt: true, prompt: 'consent' },
	] as const)('a $startPrompt start over params asks $prompt (2 A)', ({
		startPrompt,
		prompt,
	}) => {
		(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			params: { prompt: 'select_account' },
		}) as SsoAuthProtocolInstance)
			.generateAuthUrl('verifier', startPrompt, 'login');

		expect(mockedDeps.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'email',
			access_type: 'offline',
			prompt,
			redirect_uri: 'http://localhost:8055/login/github/callback',
			code_challenge: 'challenge',
			code_challenge_method: 'S256',
			state: 'challenge',
		});
	});

	test('a plain code challenge sends the verifier itself', () => {
		(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			plainCodeChallenge: true,
			scope: 'read:user',
		}) as SsoAuthProtocolInstance).generateAuthUrl('verifier', false, 'login');

		expect(mockedDeps.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'read:user',
			access_type: 'offline',
			prompt: undefined,
			redirect_uri: 'http://localhost:8055/login/github/callback',
			code_challenge: 'verifier',
			code_challenge_method: 'plain',
			state: 'verifier',
		});
	});

	test('a client error refuses the credentials', () => {
		const clientError = new errors.RPError('bad client');

		mockedDeps.authorizationUrl.mockImplementation(() => {
			throw clientError;
		});

		expect(() => {
			return (new OAuth2AuthProtocol(providerOptions, {
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
			}) as SsoAuthProtocolInstance).generateAuthUrl('verifier', false, 'login');
		}).toThrow(new InvalidCredentialsError());

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			clientError,
			'[oauth2:github] Unknown RP error',
		);
	});
});

describe('OAuth2AuthProtocol getIdentity', () => {
	test('a payload without state logs no one in', async () => {
		await expect(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			'[oauth2:github] No code, codeVerifier or state in payload',
		);

		expect(mockedDeps.oauthCallback).not.toHaveBeenCalled();
	});

	test('an invalid grant asks for a new token', async () => {
		const grantError = new errors.OPError('invalid_grant', 'expired');

		mockedDeps.oauthCallback.mockRejectedValue(grantError);

		await expect(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toThrow(new InvalidTokenError());

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			grantError,
			'[oauth2:github] Invalid grant',
		);
	});

	test('another provider error makes the service unavailable', async () => {
		const providerError = new errors.OPError('server_error', 'down');

		mockedDeps.oauthCallback.mockRejectedValue(providerError);

		await expect(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toThrow(new ServiceUnavailableError({
			service: 'oauth2',
			reason: 'Service returned unexpected response: down',
		}));

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			providerError,
			'[oauth2:github] Unknown OP error',
		);
	});

	test('an unknown error passes through', async () => {
		const networkError = new Error('socket hang up');

		mockedDeps.userinfo.mockRejectedValue(networkError);

		await expect(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toBe(networkError);

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			networkError,
			'[oauth2:github] Unknown error',
		);
	});

	test('a known user login hands its profile to the identity lookup', async () => {
		const knownIdentity = await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			identifierKey: 'login',
			emailVerifiedKey: 'verified',
			syncUserInfo: true,
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(knownIdentity).toEqual({ id: 'identity-1' });

		expect(mockedDeps.oauthCallback).toHaveBeenCalledExactlyOnceWith(
			'http://localhost:8055/login/github/callback',
			{ code: 'code', state: 'state' },
			{ code_verifier: 'verifier', state: 'challenge' },
		);

		expect(mockedDeps.userinfo).toHaveBeenCalledExactlyOnceWith('access');

		expect(fakeKit.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				logPrefix: '[oauth2:github]',
				provider: 'github',
				identifier: 'Ada',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: {
					login: 'Ada',
					email: 'ada@example.com',
					groups: [],
					verified: true,
				},
				scope: 'email',
				updatePayload: {
					auth_data: '{"refreshToken":"refresh"}',
					first_name: undefined,
					last_name: undefined,
					email: 'ada@example.com',
				},
				createPayload: {
					provider: 'github',
					first_name: undefined,
					last_name: undefined,
					email: 'ada@example.com',
					external_identifier: 'Ada',
					role: undefined,
					auth_data: '{"refreshToken":"refresh"}',
				},
				hookMeta: {
					identifier: 'Ada',
					provider: 'github',
					providerPayload: {
						accessToken: 'access',
						idToken: undefined,
						userInfo: {
							login: 'Ada',
							email: 'ada@example.com',
							groups: [],
							verified: true,
						},
					},
				},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'login', accountUserId: null },
		);
	});

	test('a login hands its unverified email claim to the lookup', async () => {
		mockedDeps.userinfo.mockResolvedValue({
			login: 'Ada',
			email: 'ada@example.com',
			verified: false,
			given: 'Ada',
			family: 'Lovelace',
		});

		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			identifierKey: 'login',
			emailVerifiedKey: 'verified',
			firstNameKey: 'given',
			lastNameKey: 'family',
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeKit.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({
				requireVerifiedEmail: true,
				emailVerifiedClaim: false,
				updatePayload: { auth_data: '{"refreshToken":"refresh"}' },
				createPayload: {
					provider: 'github',
					first_name: 'Ada',
					last_name: 'Lovelace',
					email: 'ada@example.com',
					external_identifier: 'Ada',
					role: undefined,
					auth_data: '{"refreshToken":"refresh"}',
				},
			}),
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeLogger.warn).not.toHaveBeenCalled();
	});

	// Refused, unverified, by the identity lookup
	test('an email standing in for the identifier goes with its claim', async () => {
		mockedDeps.userinfo.mockResolvedValue({
			email: 'ada@example.com',
			verified: false,
		});

		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			identifierKey: 'id',
			emailVerifiedKey: 'verified',
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeKit.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({
				identifier: 'ada@example.com',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: false,
			}),
			{ purpose: 'login', accountUserId: null },
		);
	});

	test('a profile without identifier nor email logs no one in', async () => {
		mockedDeps.userinfo.mockResolvedValue({ name: 'Ada' });

		await expect(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			identifierKey: 'login',
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			'[oauth2:github] Failed to find user identifier for provider "github"',
		);

		expect(fakeKit.resolveSsoIdentity).not.toHaveBeenCalled();
	});

	test('a register without the verified key hands no claim', async () => {
		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			identifierKey: 'login',
			allowPublicRegistration: true,
			requireVerifiedEmail: false,
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'register', accountUserId: null },
		);

		expect(fakeKit.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({
				requireVerifiedEmail: false,
				emailVerifiedClaim: undefined,
				allowPublicRegistration: true,
			}),
			{ purpose: 'register', accountUserId: null },
		);
	});

	test('a register hands a profile without an email', async () => {
		mockedDeps.userinfo.mockResolvedValue({ login: 'Ada', groups: [] });

		mockedDeps.oauthCallback.mockResolvedValue({
			access_token: 'access',
			refresh_token: 'refresh',
			scope: 'read:user',
		});

		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			identifierKey: 'login',
			emailVerifiedKey: 'verified',
			allowPublicRegistration: true,
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'register', accountUserId: null },
		);

		expect(mockedDeps.oauthCallback).toHaveBeenCalledExactlyOnceWith(
			'http://localhost:8055/register/github/callback',
			{ code: 'code', state: 'state' },
			{ code_verifier: 'verifier', state: 'challenge' },
		);

		expect(fakeKit.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({
				identifier: 'Ada',
				email: undefined,
				requireVerifiedEmail: true,
				userInfo: { login: 'Ada', groups: [] },
				scope: 'read:user',
			}),
			{ purpose: 'register', accountUserId: null },
		);
	});

	test.each([
		{ groupClaim: ['guest', 'staff'], mappedRole: 'role-staff' },
		{ groupClaim: 'guest,staff', mappedRole: 'role-staff' },
		{ groupClaim: 'guest', mappedRole: 'role-default' },
	])('a group claim $groupClaim maps the role $mappedRole', async ({
		groupClaim,
		mappedRole,
	}) => {
		mockedDeps.userinfo.mockResolvedValue({ login: 'Ada', teams: groupClaim });

		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			identifierKey: 'login',
			groupClaimName: 'teams',
			defaultRoleId: 'role-default',
			roleMapping: { staff: 'role-staff' },
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeKit.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({
				updatePayload: {
					auth_data: '{"refreshToken":"refresh"}',
					role: mappedRole,
				},
				createPayload: expect.objectContaining({ role: mappedRole }),
			}),
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeLogger.debug).not.toHaveBeenCalled();
	});

	test('a role mapping without a group claim logs it', async () => {
		mockedDeps.userinfo.mockResolvedValue({ login: 'Ada' });

		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			identifierKey: 'login',
			defaultRoleId: 'role-default',
			roleMapping: { staff: 'role-staff' },
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeLogger.debug).toHaveBeenCalledExactlyOnceWith(
			'[oauth2:github] Configured group claim with name "groups" does not'
			+ ' exist or is empty.',
		);

		expect(fakeKit.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({
				createPayload: expect.objectContaining({ role: 'role-default' }),
			}),
			{ purpose: 'login', accountUserId: null },
		);
	});

	test('a plain code challenge sends the verifier as state', async () => {
		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
			plainCodeChallenge: true,
		}).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'link', accountUserId: 'user-1' },
		);

		expect(mockedDeps.oauthCallback).toHaveBeenCalledExactlyOnceWith(
			'http://localhost:8055/link/github/callback',
			{ code: 'code', state: 'state' },
			{ code_verifier: 'verifier', state: 'verifier' },
		);
	});
});

describe('OAuth2AuthProtocol login and refresh', () => {
	test('a login stores the refresh token the provider rotated', async () => {
		mockedDeps.clientRefresh.mockResolvedValue({ refresh_token: 'rotated' });

		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}).login({
			identity: {
				id: 'identity-1',
				auth_data: '{"refreshToken":"refresh"}',
			},
		} as any, {});

		expect(mockedDeps.clientRefresh).toHaveBeenCalledExactlyOnceWith('refresh');

		expect(fakeKit.updateIdentityAuthData).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			'identity-1',
			'{"refreshToken":"rotated"}',
		);
	});

	test('a refresh the provider does not rotate stores nothing', async () => {
		mockedDeps.clientRefresh.mockResolvedValue({});

		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}).refresh({
			identity: { id: 'identity-1', auth_data: { refreshToken: 'refresh' } },
		} as any);

		expect(mockedDeps.clientRefresh).toHaveBeenCalledExactlyOnceWith('refresh');
		expect(fakeKit.updateIdentityAuthData).not.toHaveBeenCalled();
	});

	test('session data that is not JSON refreshes nothing', async () => {
		await new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}).refresh({
			identity: { id: 'identity-1', auth_data: 'not-json' },
		} as any);

		expect(fakeLogger.warn).toHaveBeenCalledExactlyOnceWith(
			'[oauth2:github] Session data of identity "identity-1" isn\'t valid JSON',
		);

		expect(mockedDeps.clientRefresh).not.toHaveBeenCalled();
	});

	test('a refused refresh asks for a new token', async () => {
		const grantError = new errors.OPError('invalid_grant', 'revoked');

		mockedDeps.clientRefresh.mockRejectedValue(grantError);

		await expect(new OAuth2AuthProtocol(providerOptions, {
			provider: 'github',
			authorizeUrl: 'https://idp.example.com/authorize',
			accessUrl: 'https://idp.example.com/token',
			profileUrl: 'https://idp.example.com/profile',
			clientId: 'client-id',
			clientSecret: 'client-secret',
		}).refresh({
			identity: { id: 'identity-1', auth_data: { refreshToken: 'refresh' } },
		} as any)).rejects.toThrow(new InvalidTokenError());

		expect(fakeKit.updateIdentityAuthData).not.toHaveBeenCalled();
	});
});
