import {
	InvalidAuthProviderConfigError,
	InvalidCredentialsError,
	InvalidProviderError,
	InvalidTokenError,
	ServiceUnavailableError,
} from '@directus/errors';
import { Issuer } from 'openid-client';
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from 'vitest';
import { createOpenIDAuthProtocol } from './openid-protocol.js';

const openidMocks = vi.hoisted(() => {
	class OPError extends Error {
		constructor(errorFields: Record<string, unknown>) {
			super();
			Object.assign(this, errorFields);
		}
	}

	class RPError extends Error {}

	return { discoverIssuer: vi.fn(), OPError, RPError };
});

vi.mock('openid-client', () => {
	return {
		Issuer: { discover: openidMocks.discoverIssuer },
		custom: { http_options: 'http_options' },
		generators: {
			codeVerifier: () => 'verifier',
			codeChallenge: (codeVerifier: string) => `challenge-of-${codeVerifier}`,
		},
		errors: { OPError: openidMocks.OPError, RPError: openidMocks.RPError },
	};
});

let fakeContext: any;
let fakeClient: any;
let createClient: ReturnType<typeof vi.fn>;
let OpenIDAuthProtocol: any;

beforeEach(() => {
	fakeClient = {
		issuer: { metadata: {} },
		authorizationUrl: vi.fn(() => 'https://idp.example.com/authorize'),
		callback: vi.fn(async () => {
			return {
				access_token: 'access',
				refresh_token: 'refresh',
				id_token: 'id-token',
				claims: () => {
					return {
						sub: 'Ada',
						email: 'ada@example.com',
						email_verified: true,
						given_name: 'Ada',
						family_name: 'Lovelace',
					};
				},
			};
		}),
		userinfo: vi.fn(),
		refresh: vi.fn(async () => ({ refresh_token: 'refresh-2' })),
	};

	createClient = vi.fn(() => fakeClient);

	openidMocks.discoverIssuer.mockResolvedValue({
		metadata: { response_types_supported: ['code'] },
		Client: function (
			clientMetadata: unknown,
			clientJwks: unknown,
		) {
			return createClient(clientMetadata, clientJwks);
		},
	});

	vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);

	class FakeAuthProtocol {
		knex: unknown;
		schema: unknown;
		identityKind: string;

		constructor(options: any, config: Record<string, any>) {
			this.knex = options.knex;
			this.schema = options.schema;
			this.identityKind = config['provider'];
		}
	}

	const callbackUrls: Record<string, string> = {
		login: 'http://localhost:8055/auth/login/oidc/callback',
		link: 'http://localhost:8055/users/me/identities/oidc/callback',
		register: 'http://localhost:8055/users/register/oidc/callback',
		reauthenticate: 'http://localhost:8055/auth/reauthenticate/oidc/callback',
	};

	fakeContext = {
		logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
		auth: {
			PasswordAuthProtocol: FakeAuthProtocol,
			FLOW_PURPOSES: ['login', 'link', 'register', 'reauthenticate'],
			toCallbackUrl: (_provider: string, flowPurpose: string) => {
				return callbackUrls[flowPurpose];
			},
			getConfigFromEnv: vi.fn(),
			resolveSsoIdentity: vi.fn(async () => ({ id: 'identity-1' })),
			updateIdentityAuthData: vi.fn(),
		},
	};

	OpenIDAuthProtocol = createOpenIDAuthProtocol(fakeContext).protocolClass;
});

afterEach(() => {
	vi.restoreAllMocks();
	openidMocks.discoverIssuer.mockReset();
	delete (Issuer as any)['http_options'];
});

describe('OpenIDAuthProtocol constructor', () => {
	test.each([
		{ issuerUrl: undefined, clientId: 'client-id', clientSecret: 'secret' },
		{ issuerUrl: 'https://idp.example.com', clientId: undefined },
		{ issuerUrl: 'https://idp.example.com', clientId: 'client-id' },
		{
			issuerUrl: 'https://idp.example.com',
			clientId: 'client-id',
			clientTokenEndpointAuthMethod: 'private_key_jwt',
		},
	])('a config missing a credential is refused: %j', (providerConfig) => {
		expect(() => {
			return new OpenIDAuthProtocol(
				{ knex: 'knex-handle', schema: 'schema-handle' },
				{ provider: 'oidc', ...providerConfig },
			);
		}).toThrow(new InvalidAuthProviderConfigError({ provider: 'oidc' }));

		expect(fakeContext.logger.error).toHaveBeenCalledExactlyOnceWith(
			'[openid:oidc] Invalid provider config',
		);
	});

	test('a config without a provider is refused', () => {
		expect(() => {
			return new OpenIDAuthProtocol(
				{ knex: 'knex-handle', schema: 'schema-handle' },
				{
					issuerUrl: 'https://idp.example.com',
					clientId: 'client-id',
					clientSecret: 'secret',
				},
			);
		}).toThrow(new InvalidAuthProviderConfigError({ provider: undefined }));

		expect(fakeContext.logger.error).toHaveBeenCalledExactlyOnceWith(
			'[openid:undefined] Invalid provider config',
		);
	});

	test('a role mapping array is refused', () => {
		expect(() => {
			return new OpenIDAuthProtocol(
				{ knex: 'knex-handle', schema: 'schema-handle' },
				{
					provider: 'oidc',
					issuerUrl: 'https://idp.example.com',
					clientId: 'client-id',
					clientSecret: 'secret',
					roleMapping: ['admins'],
				},
			);
		}).toThrow(new InvalidProviderError());

		expect(fakeContext.logger.error).toHaveBeenCalledExactlyOnceWith(
			'[openid:oidc] Expected a JSON-Object as role mapping, got an Array'
				+ ' instead. Make sure you declare the variable with \'json:\' prefix.',
		);
	});

	test('keeps the provider kind and the knex', () => {
		const openidProvider = new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		);

		expect(openidProvider.identityKind).toBe('oidc');
		expect(openidProvider.knex).toBe('knex-handle');
	});

	test('a failed discovery exits the process', async () => {
		const discoveryError = new Error('unreachable');
		openidMocks.discoverIssuer.mockRejectedValue(discoveryError);

		new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		);

		await vi.waitFor(() => {
			expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
		});

		expect(fakeContext.logger.error.mock.calls).toEqual([
			[discoveryError, '[openid:oidc] Failed to fetch provider config'],
			[
				'[openid:oidc] AUTH_OIDC_ISSUER_DISCOVERY_MUST_SUCCEED is enabled'
					+ ' and discovery failed, exiting',
			],
		]);
	});

	test('a failed discovery not required to succeed keeps running', async () => {
		const discoveryError = new Error('unreachable');
		openidMocks.discoverIssuer.mockRejectedValue(discoveryError);

		new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				issuerDiscoveryMustSucceed: false,
			},
		);

		await vi.waitFor(() => {
			expect(fakeContext.logger.error).toHaveBeenCalledExactlyOnceWith(
				discoveryError,
				'[openid:oidc] Failed to fetch provider config',
			);
		});

		expect(process.exit).not.toHaveBeenCalled();
	});
});

describe('OpenIDAuthProtocol client', () => {
	test('a client secret config builds the client of every callback', async () => {
		new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		);

		await vi.waitFor(() => {
			expect(createClient).toHaveBeenCalledExactlyOnceWith(
				{
					client_id: 'client-id',
					client_secret: 'secret',
					redirect_uris: [
						'http://localhost:8055/auth/login/oidc/callback',
						'http://localhost:8055/users/me/identities/oidc/callback',
						'http://localhost:8055/users/register/oidc/callback',
						'http://localhost:8055/auth/reauthenticate/oidc/callback',
					],
					response_types: ['code'],
				},
				undefined,
			);
		});

		expect(openidMocks.discoverIssuer).toHaveBeenCalledExactlyOnceWith(
			'https://idp.example.com',
		);

		expect(fakeContext.auth.getConfigFromEnv.mock.calls).toEqual([
			['AUTH_OIDC_CLIENT_HTTP_'],
			[
				'AUTH_OIDC_CLIENT_',
				{
					omitKey: [
						'AUTH_OIDC_CLIENT_ID',
						'AUTH_OIDC_CLIENT_SECRET',
						'AUTH_OIDC_CLIENT_PRIVATE_KEYS',
					],
					omitPrefix: ['AUTH_OIDC_CLIENT_HTTP_'],
					type: 'underscore',
				},
			],
		]);

		expect((Issuer as any)['http_options']).toBeUndefined();
		expect(fakeClient['http_options']).toBeUndefined();
	});

	test('a private key jwt config passes the keys, no secret', async () => {
		fakeContext.auth.getConfigFromEnv
			.mockReturnValueOnce(undefined)
			.mockReturnValueOnce({ id_token_signed_response_alg: 'RS512' });

		new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientTokenEndpointAuthMethod: 'private_key_jwt',
				clientPrivateKeys: ['private-key'],
			},
		);

		await vi.waitFor(() => {
			expect(createClient).toHaveBeenCalledExactlyOnceWith(
				{
					client_id: 'client-id',
					redirect_uris: [
						'http://localhost:8055/auth/login/oidc/callback',
						'http://localhost:8055/users/me/identities/oidc/callback',
						'http://localhost:8055/users/register/oidc/callback',
						'http://localhost:8055/auth/reauthenticate/oidc/callback',
					],
					response_types: ['code'],
					id_token_signed_response_alg: 'RS512',
				},
				{ keys: ['private-key'] },
			);
		});
	});

	test('the client http options reach the issuer and the client', async () => {
		fakeContext.auth.getConfigFromEnv.mockReturnValueOnce({ timeout: 9000 });

		new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		);

		await vi.waitFor(() => {
			expect(createClient).toHaveBeenCalledOnce();
		});

		expect((Issuer as any)['http_options'](
			'https://idp.example.com',
			{ timeout: 3500, retry: 0 },
		)).toEqual({ timeout: 9000, retry: 0 });

		expect(fakeClient['http_options'](
			'https://idp.example.com',
			{ timeout: 3500, retry: 0 },
		)).toEqual({ timeout: 9000, retry: 0 });
	});

	test('a provider without the code flow is refused', async () => {
		openidMocks.discoverIssuer.mockResolvedValue({
			metadata: { response_types_supported: ['id_token'] },
		});

		await expect(new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				issuerDiscoveryMustSucceed: false,
			},
		).generateAuthUrl('verifier'))
			.rejects.toThrow(new InvalidAuthProviderConfigError({ provider: 'oidc' }));

		expect(fakeContext.logger.error).toHaveBeenCalledWith(
			'[openid:oidc] OpenID provider does not support required code flow',
		);
	});

	test('a discovered client is reused', async () => {
		const openidProvider = new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		);

		await vi.waitFor(() => {
			expect(createClient).toHaveBeenCalledOnce();
		});

		await openidProvider.generateAuthUrl('verifier');

		expect(openidMocks.discoverIssuer).toHaveBeenCalledOnce();
		expect(createClient).toHaveBeenCalledOnce();
	});
});

describe('OpenIDAuthProtocol generateAuthUrl', () => {
	test('generates the code verifier', () => {
		expect(new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).generateCodeVerifier()).toBe('verifier');
	});

	test.each([
		{
			purpose: 'login',
			reprompt: false,
			prompt: undefined,
			redirectUri: 'http://localhost:8055/auth/login/oidc/callback',
		},
		{
			purpose: 'login',
			reprompt: true,
			prompt: 'consent',
			redirectUri: 'http://localhost:8055/auth/login/oidc/callback',
		},
		{
			purpose: 'link',
			reprompt: true,
			prompt: 'login',
			redirectUri: 'http://localhost:8055/users/me/identities/oidc/callback',
		},
		{
			purpose: 'register',
			reprompt: false,
			prompt: undefined,
			redirectUri: 'http://localhost:8055/users/register/oidc/callback',
		},
	] as const)('a $purpose flow, reprompt $reprompt, asks prompt $prompt', async ({
		purpose,
		reprompt,
		prompt,
		redirectUri,
	}) => {
		const authUrl = await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).generateAuthUrl('verifier', reprompt, purpose);

		expect(authUrl).toBe('https://idp.example.com/authorize');

		expect(fakeClient.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'openid profile email',
			access_type: 'offline',
			prompt,
			redirect_uri: redirectUri,
			code_challenge: 'challenge-of-verifier',
			code_challenge_method: 'S256',
			state: 'challenge-of-verifier',
			nonce: 'challenge-of-verifier',
		});
	});

	test('a reauthenticate flow asks a fresh login (156 A)', async () => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).generateAuthUrl('verifier', false, 'reauthenticate');

		expect(fakeClient.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'openid profile email',
			access_type: 'offline',
			prompt: 'login',
			max_age: 0,
			redirect_uri: 'http://localhost:8055/auth/reauthenticate/oidc/callback',
			code_challenge: 'challenge-of-verifier',
			code_challenge_method: 'S256',
			state: 'challenge-of-verifier',
			nonce: 'challenge-of-verifier',
		});
	});

	test('a prompt none login asks no screen of the login hint (92 A)', async () => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).generateAuthUrl('verifier', 'none', 'login', 'ana@x.io');

		expect(fakeClient.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'openid profile email',
			access_type: 'offline',
			prompt: 'none',
			login_hint: 'ana@x.io',
			redirect_uri: 'http://localhost:8055/auth/login/oidc/callback',
			code_challenge: 'challenge-of-verifier',
			code_challenge_method: 'S256',
			state: 'challenge-of-verifier',
			nonce: 'challenge-of-verifier',
		});
	});

	test('a login flow defaults to no prompt', async () => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).generateAuthUrl('verifier');

		expect(fakeClient.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'openid profile email',
			access_type: 'offline',
			prompt: undefined,
			redirect_uri: 'http://localhost:8055/auth/login/oidc/callback',
			code_challenge: 'challenge-of-verifier',
			code_challenge_method: 'S256',
			state: 'challenge-of-verifier',
			nonce: 'challenge-of-verifier',
		});
	});

	test.each([
		{ purpose: 'login', prompt: 'none' },
		{ purpose: 'link', prompt: 'login' },
	] as const)('a $purpose flow under params asks $prompt (point 14 A)', async ({
		purpose,
		prompt,
	}) => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				params: { prompt: 'none' },
			},
		).generateAuthUrl('verifier', false, purpose);

		expect(fakeClient.authorizationUrl.mock.calls[0]![0].prompt)
			.toBe(prompt);
	});

	test.each([
		{ startPrompt: false, prompt: 'select_account' },
		{ startPrompt: 'none', prompt: 'none' },
		{ startPrompt: true, prompt: 'consent' },
	] as const)('a $startPrompt start over params asks $prompt (2 A)', async ({
		startPrompt,
		prompt,
	}) => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				params: { prompt: 'select_account' },
			},
		).generateAuthUrl('verifier', startPrompt, 'login');

		expect(fakeClient.authorizationUrl.mock.calls[0]![0].prompt)
			.toBe(prompt);
	});

	test('a plain code challenge sends the verifier, under the scope', async () => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				plainCodeChallenge: true,
				scope: 'openid',
				params: 'not-an-object',
			},
		).generateAuthUrl('verifier', false, 'login');

		expect(fakeClient.authorizationUrl).toHaveBeenCalledExactlyOnceWith({
			scope: 'openid',
			access_type: 'offline',
			prompt: undefined,
			redirect_uri: 'http://localhost:8055/auth/login/oidc/callback',
			code_challenge: 'verifier',
			code_challenge_method: 'plain',
			state: 'verifier',
			nonce: 'verifier',
		});
	});

	test('an OP error turns into a service unavailable error', async () => {
		const providerError = new openidMocks.OPError({
			error: 'server_error',
			error_description: 'The provider is down',
		});

		fakeClient.authorizationUrl.mockImplementation(() => {
			throw providerError;
		});

		await expect(new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).generateAuthUrl('verifier')).rejects.toThrow(new ServiceUnavailableError({
			service: 'openid',
			reason: 'Service returned unexpected response: The provider is down',
		}));

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			providerError,
			'[openid:oidc] Unknown OP error',
		);
	});
});

describe('OpenIDAuthProtocol getIdentity', () => {
	test.each([
		{ codeVerifier: 'verifier', state: 'state' },
		{ code: 'code', state: 'state' },
		{ code: 'code', codeVerifier: 'verifier' },
	])('a payload missing a field is refused: %j', async (callbackPayload) => {
		await expect(new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).getIdentity(callbackPayload, { purpose: 'login', accountUserId: null }))
			.rejects.toThrow(new InvalidCredentialsError());

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[openid:oidc] No code, codeVerifier or state in payload',
		);
	});

	test('a login resolves the identity of the ID-token claims', async () => {
		const resolvedIdentity = await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				allowPublicRegistration: true,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state', iss: 'idp' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(resolvedIdentity).toEqual({ id: 'identity-1' });

		expect(fakeClient.callback).toHaveBeenCalledExactlyOnceWith(
			'http://localhost:8055/auth/login/oidc/callback',
			{ code: 'code', state: 'state', iss: 'idp' },
			{
				code_verifier: 'verifier',
				state: 'challenge-of-verifier',
				nonce: 'challenge-of-verifier',
			},
		);

		expect(fakeClient.userinfo).not.toHaveBeenCalled();

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				logPrefix: '[openid:oidc]',
				provider: 'oidc',
				identifier: 'Ada',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: {
					sub: 'Ada',
					email: 'ada@example.com',
					email_verified: true,
					given_name: 'Ada',
					family_name: 'Lovelace',
				},
				scope: 'openid profile email',
				updatePayload: { auth_data: '{"refreshToken":"refresh"}' },
				createPayload: {
					provider: 'oidc',
					first_name: 'Ada',
					last_name: 'Lovelace',
					email: 'ada@example.com',
					external_identifier: 'Ada',
					role: undefined,
					auth_data: '{"refreshToken":"refresh"}',
				},
				hookMeta: {
					identifier: 'Ada',
					provider: 'oidc',
					providerPayload: {
						accessToken: 'access',
						idToken: 'id-token',
						userInfo: {
							sub: 'Ada',
							email: 'ada@example.com',
							email_verified: true,
							given_name: 'Ada',
							family_name: 'Lovelace',
						},
					},
				},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		);
	});

	test('a reauthenticate passes the auth_time claim on (156 A)', async () => {
		fakeClient.callback.mockResolvedValue({
			access_token: 'access',
			scope: 'openid',
			claims: () => ({ sub: 'Ada', auth_time: 1_765_188_000 }),
		});

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'reauthenticate', accountUserId: 'user-1' },
		);

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({
				authTime: 1_765_188_000,
				userInfo: { sub: 'Ada' },
			}),
			{ purpose: 'reauthenticate', accountUserId: 'user-1' },
		);
	});

	test('takes auth_time from the signed ID token only (156 A)', async () => {
		fakeClient.issuer.metadata['userinfo_endpoint'] = 'https://idp/userinfo';

		fakeClient.callback.mockResolvedValue({
			access_token: 'access',
			claims: () => ({ sub: 'Ada', auth_time: 1_765_188_000 }),
		});

		fakeClient.userinfo.mockResolvedValue({ auth_time: 1_765_190_000 });

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'reauthenticate', accountUserId: 'user-1' },
		);

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({ authTime: 1_765_188_000 }),
			{ purpose: 'reauthenticate', accountUserId: 'user-1' },
		);
	});

	test.each([
		{
			title: 'another email drops the ID token\'s email_verified',
			userinfoClaims: { email: 'eve@example.com' },
			email: 'eve@example.com',
			emailVerifiedClaim: undefined,
		},
		{
			title: 'another email comes with its own email_verified',
			userinfoClaims: { email: 'eve@example.com', email_verified: false },
			email: 'eve@example.com',
			emailVerifiedClaim: false,
		},
		{
			title: 'the same email in another case keeps the ID token\'s',
			userinfoClaims: { email: 'Ada@Example.com' },
			email: 'Ada@Example.com',
			emailVerifiedClaim: true,
		},
	])('a userinfo with $title', async ({
		userinfoClaims,
		email,
		emailVerifiedClaim,
	}) => {
		fakeClient.issuer.metadata['userinfo_endpoint'] = 'https://idp/userinfo';

		fakeClient.callback.mockResolvedValue({
			access_token: 'access',
			claims: () => {
				return { sub: 'Ada', email: 'ada@example.com', email_verified: true };
			},
		});

		fakeClient.userinfo.mockResolvedValue(userinfoClaims);

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({ email, emailVerifiedClaim }),
			{ purpose: 'login', accountUserId: null },
		);
	});

	test('a link merges the userinfo claims and syncs the user info', async () => {
		fakeClient.issuer.metadata['userinfo_endpoint'] = 'https://idp/userinfo';

		fakeClient.callback.mockResolvedValue({
			access_token: 'access',
			token_type: 'N_A',
			scope: 'openid email',
			claims: () => ({ sub: 'Ada' }),
		});

		fakeClient.userinfo.mockResolvedValue({
			email: 'ada@example.com',
			address: { country: 'UK' },
		});

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				plainCodeChallenge: true,
				syncUserInfo: true,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'link', accountUserId: 'user-1' },
		);

		expect(fakeClient.callback).toHaveBeenCalledExactlyOnceWith(
			'http://localhost:8055/users/me/identities/oidc/callback',
			{ code: 'code', state: 'state', iss: undefined },
			{ code_verifier: 'verifier', state: 'verifier', nonce: 'verifier' },
		);

		// 454 A: the token set, whose ID token's subject the userinfo must answer;
		// 466 A: as a Bearer token, whatever token_type the provider answered
		expect(fakeClient.userinfo).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ access_token: 'access' }),
			{ tokenType: 'Bearer' },
		);

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				logPrefix: '[openid:oidc]',
				provider: 'oidc',
				identifier: 'Ada',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				userInfo: {
					'sub': 'Ada',
					'email': 'ada@example.com',
					'address.country': 'UK',
				},
				scope: 'openid email',
				updatePayload: {
					auth_data: undefined,
					first_name: undefined,
					last_name: undefined,
					email: 'ada@example.com',
				},
				createPayload: {
					provider: 'oidc',
					first_name: undefined,
					last_name: undefined,
					email: 'ada@example.com',
					external_identifier: 'Ada',
					role: undefined,
					auth_data: undefined,
				},
				hookMeta: {
					identifier: 'Ada',
					provider: 'oidc',
					providerPayload: {
						accessToken: 'access',
						idToken: undefined,
						userInfo: {
							'sub': 'Ada',
							'email': 'ada@example.com',
							'address.country': 'UK',
						},
					},
				},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'link', accountUserId: 'user-1' },
		);
	});

	test.each([
		{ groups: ['staff', 'admins'], role: 'role-admin' },
		{ groups: 'staff,admins', role: 'role-admin' },
		{ groups: ['staff'], role: 'role-default' },
		{ groups: 'admins', role: 'role-admin' },
		{ groups: 42, role: 'role-default' },
	])('the groups $groups map to the role $role', async ({ groups, role }) => {
		fakeClient.callback.mockResolvedValue({
			claims: () => ({ sub: 'Ada', memberOf: groups }),
		});

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				defaultRoleId: 'role-default',
				groupClaimName: 'memberOf',
				roleMapping: { admins: 'role-admin' },
				scope: 'openid groups',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(
			fakeContext.auth.resolveSsoIdentity.mock.calls[0][1].updatePayload,
		).toEqual({ auth_data: undefined, role });

		expect(fakeContext.auth.resolveSsoIdentity.mock.calls[0][1].scope)
			.toBe('openid groups');

		expect(fakeContext.logger.debug).not.toHaveBeenCalled();
	});

	test.each([undefined, ''])('a role mapping with group claim %j logs it', async (
		groupClaim,
	) => {
		fakeClient.callback.mockResolvedValue({
			refresh_token: 'refresh',
			claims: () => ({ sub: 'Ada', groups: groupClaim }),
		});

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				defaultRoleId: 'role-default',
				roleMapping: { admins: 'role-admin' },
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeContext.logger.debug).toHaveBeenCalledExactlyOnceWith(
			'[openid:oidc] Configured group claim with name "groups" does not'
				+ ' exist or is empty.',
		);

		expect(
			fakeContext.auth.resolveSsoIdentity.mock.calls[0][1].updatePayload,
		).toEqual({ auth_data: '{"refreshToken":"refresh"}', role: 'role-default' });
	});

	test('154 A: the ID token\'s own claims are not stored', async () => {
		fakeClient.callback.mockResolvedValue({
			claims: () => {
				return {
					iss: 'https://idp.example.com',
					aud: ['client-id', 'other-client'],
					azp: 'client-id',
					exp: 1765193619,
					iat: 1765190019,
					nbf: 1765190019,
					auth_time: 1765190000,
					nonce: 'challenge-of-verifier',
					acr: '1',
					amr: ['pwd', 'mfa'],
					at_hash: 'at-hash',
					c_hash: 'c-hash',
					sid: 'idp-session',
					jti: 'token-id',
					sub: 'Ada',
					email: 'ada@example.com',
					groups: ['staff'],
				};
			},
		});

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeContext.auth.resolveSsoIdentity.mock.calls[0][1].userInfo)
			.toEqual({ 'sub': 'Ada', 'email': 'ada@example.com', 'groups.0': 'staff' });

		expect(
			fakeContext.auth.resolveSsoIdentity.mock.calls[0][1].hookMeta
				.providerPayload.userInfo,
		).toEqual({
			'iss': 'https://idp.example.com',
			'aud.0': 'client-id',
			'aud.1': 'other-client',
			'azp': 'client-id',
			'exp': 1765193619,
			'iat': 1765190019,
			'nbf': 1765190019,
			'auth_time': 1765190000,
			'nonce': 'challenge-of-verifier',
			'acr': '1',
			'amr.0': 'pwd',
			'amr.1': 'mfa',
			'at_hash': 'at-hash',
			'c_hash': 'c-hash',
			'sid': 'idp-session',
			'jti': 'token-id',
			'sub': 'Ada',
			'email': 'ada@example.com',
			'groups.0': 'staff',
		});
	});

	test('the email stands in for a missing identifier', async () => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				identifierKey: 'oid',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeContext.auth.resolveSsoIdentity.mock.calls[0][1].identifier)
			.toBe('ada@example.com');
	});

	test('no identifier nor email logs no one in', async () => {
		fakeClient.callback.mockResolvedValue({ claims: () => ({}) });

		await expect(new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[openid:oidc] Failed to find user identifier for provider "oidc"',
		);

		expect(fakeContext.auth.resolveSsoIdentity).not.toHaveBeenCalled();
	});

	test('hands a profile without an email, and the opt out', async () => {
		fakeClient.callback.mockResolvedValue({ claims: () => ({ sub: 'Ada' }) });

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				requireVerifiedEmail: false,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'register', accountUserId: null },
		);

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			expect.objectContaining({
				identifier: 'Ada',
				email: undefined,
				requireVerifiedEmail: false,
				emailVerifiedClaim: undefined,
			}),
			{ purpose: 'register', accountUserId: null },
		);
	});

	// Refused, unverified, by the identity lookup
	test('an email standing in for the identifier goes with its claim', async () => {
		fakeClient.callback.mockResolvedValue({
			claims: () => {
				return {
					sub: 'Ada',
					email: 'ada@example.com',
					email_verified: false,
				};
			},
		});

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
				identifierKey: 'oid',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		);

		expect(fakeContext.auth.resolveSsoIdentity).toHaveBeenCalledExactlyOnceWith(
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

	test('an invalid grant turns into an invalid token error', async () => {
		const grantError = new openidMocks.OPError({ error: 'invalid_grant' });
		fakeClient.callback.mockRejectedValue(grantError);

		await expect(new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toThrow(new InvalidTokenError());

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			grantError,
			'[openid:oidc] Invalid grant',
		);
	});

	test('an RP error turns into an invalid credentials error', async () => {
		const clientError = new openidMocks.RPError();
		fakeClient.callback.mockRejectedValue(clientError);

		await expect(new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			clientError,
			'[openid:oidc] Unknown RP error',
		);
	});

	test('a userinfo of another subject is refused (454 A)', async () => {
		fakeClient.issuer.metadata['userinfo_endpoint'] = 'https://idp/userinfo';

		fakeClient.userinfo.mockRejectedValue(
			new openidMocks.RPError('userinfo sub mismatch'),
		);

		await expect(new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', accountUserId: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(fakeClient.userinfo).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id_token: 'id-token' }),
			{ tokenType: 'Bearer' },
		);
	});
});

describe('OpenIDAuthProtocol refresh', () => {
	test.each([
		{ authData: '{"refreshToken":"refresh"}' },
		{ authData: { refreshToken: 'refresh' } },
	])('a login refreshes the identity token of $authData', async ({
		authData,
	}) => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).login({ identity: { id: 'identity-1', auth_data: authData } });

		expect(fakeClient.refresh).toHaveBeenCalledExactlyOnceWith('refresh');

		expect(fakeContext.auth.updateIdentityAuthData)
			.toHaveBeenCalledExactlyOnceWith(
				{ knex: 'knex-handle', schema: 'schema-handle' },
				'identity-1',
				'{"refreshToken":"refresh-2"}',
			);
	});

	test('a session data with a __proto__ key still refreshes', async () => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).refresh({
			identity: {
				id: 'identity-1',
				auth_data: '{"__proto__":{"polluted":true},"refreshToken":"refresh"}',
			},
		});

		expect(fakeClient.refresh).toHaveBeenCalledExactlyOnceWith('refresh');
		expect(({} as any).polluted).toBeUndefined();
	});

	test('a session data not JSON is logged, refreshing nothing', async () => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).refresh({ identity: { id: 'identity-1', auth_data: 'not-json' } });

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[openid:oidc] Session data of identity "identity-1" isn\'t valid JSON',
		);

		expect(fakeClient.refresh).not.toHaveBeenCalled();
	});

	test('a user without an identity refreshes nothing', async () => {
		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).refresh({ identity: null });

		expect(fakeClient.refresh).not.toHaveBeenCalled();
	});

	test('a refresh with no new token keeps the stored one', async () => {
		fakeClient.refresh.mockResolvedValue({});

		await new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).refresh({
			identity: { id: 'identity-1', auth_data: { refreshToken: 'refresh' } },
		});

		expect(fakeClient.refresh).toHaveBeenCalledExactlyOnceWith('refresh');
		expect(fakeContext.auth.updateIdentityAuthData).not.toHaveBeenCalled();
	});

	test('an unknown refresh error is rethrown as is', async () => {
		const networkError = new Error('network down');
		fakeClient.refresh.mockRejectedValue(networkError);

		await expect(new OpenIDAuthProtocol(
			{ knex: 'knex-handle', schema: 'schema-handle' },
			{
				provider: 'oidc',
				issuerUrl: 'https://idp.example.com',
				clientId: 'client-id',
				clientSecret: 'secret',
			},
		).refresh({
			identity: { id: 'identity-1', auth_data: { refreshToken: 'refresh' } },
		})).rejects.toBe(networkError);

		expect(fakeContext.logger.warn).toHaveBeenCalledExactlyOnceWith(
			networkError,
			'[openid:oidc] Unknown error',
		);
	});
});
