import { InvalidCredentialsError } from '@directus/errors';
import knex, { type Knex } from 'knex';
import { MockClient, createTracker, type Tracker } from 'knex-mock-client';
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from 'vitest';
import emitter from '../../emitter.js';
import { OAuth2AuthProtocol } from './oauth2.js';

const mockedDeps = vi.hoisted(() => {
	return {
		logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
		createOne: vi.fn(),
		createIdentity: vi.fn(),
		updateIdentity: vi.fn(),
		updateOne: vi.fn(),
		readPublicRegistrationOrRefuse: vi.fn(),
		authorizationUrl: vi.fn(),
		oauthCallback: vi.fn(async () => {
			return { access_token: 'access', refresh_token: 'refresh' };
		}),
		profileGroups: [] as string[],
		emailVerified: true as unknown,
		email: 'ada@example.com' as string | undefined,
	};
});

vi.mock('openid-client', () => {
	return {
		Issuer: function () {
			return {
				Client: function () {
					return {
						oauthCallback: mockedDeps.oauthCallback,
						authorizationUrl: mockedDeps.authorizationUrl,
						userinfo: async () => {
							return {
								login: 'Ada',
								email: mockedDeps.email,
								groups: mockedDeps.profileGroups,
								verified: mockedDeps.emailVerified,
							};
						},
					};
				},
			};
		},
		generators: { codeChallenge: () => 'challenge' },
		errors: { OPError: class {}, RPError: class {} },
	};
});

vi.mock('@directus/env', async (importOriginal) => {
	const actualEnv = await importOriginal<typeof import('@directus/env')>();

	return {
		...actualEnv,
		useEnv: () => ({ ...actualEnv.useEnv(), PUBLIC_URL: 'http://localhost:8055' }),
	};
});

vi.mock('../../utils/get-config-from-env.js', () => {
	return { getConfigFromEnv: vi.fn(() => ({})) };
});

vi.mock('../../auth.js', () => ({ getAuthProvider: vi.fn() }));

vi.mock('../../logger/index.js', () => {
	return {
		useLogger: () => mockedDeps.logger,
	};
});

vi.mock('../../database/index.js', () => {
	return {
		default: vi.fn(() => 'database-handle'),
	};
});

vi.mock('../../emitter.js', () => {
	return {
		default: { emitFilter: vi.fn() },
	};
});

vi.mock('../../services/users.js', () => {
	return {
		UsersService: vi.fn(function () {
			return {
				createOne: mockedDeps.createOne,
				updateOne: mockedDeps.updateOne,
			};
		}),
		readPublicRegistrationOrRefuse: mockedDeps.readPublicRegistrationOrRefuse,
	};
});

vi.mock('../../services/items.js', () => {
	return {
		ItemsService: vi.fn(function () {
			return {
				createOne: mockedDeps.createIdentity,
				updateOne: mockedDeps.updateIdentity,
			};
		}),
	};
});

vi.mock('../../utils/transaction.js', () => {
	return {
		transaction: vi.fn((trxKnex, runInTransaction) => runInTransaction(trxKnex)),
	};
});

vi.mock('../../services/authentication.js', () => {
	return { AuthenticationService: vi.fn() };
});

vi.mock('../../middleware/respond.js', () => ({ respond: vi.fn() }));

let mockedKnex: Knex;
let knexTracker: Tracker;

beforeAll(() => {
	mockedKnex = knex.default({ client: MockClient });
	knexTracker = createTracker(mockedKnex);
});

beforeEach(() => {
	vi.mocked(emitter.emitFilter).mockImplementation(
		async (_eventName: any, eventPayload: any) => eventPayload,
	);
});

afterEach(() => {
	knexTracker.reset();
	vi.resetAllMocks();
	mockedDeps.profileGroups = [];
	mockedDeps.emailVerified = true;
	mockedDeps.email = 'ada@example.com';
});

describe('OAuth2AuthProtocol generateAuthUrl', () => {
	test.each([
		{
			purpose: 'login',
			reprompt: false,
			prompt: undefined,
			redirectUri: 'http://localhost:8055/auth/login/github/callback',
		},
		{
			purpose: 'login',
			reprompt: true,
			prompt: 'consent',
			redirectUri: 'http://localhost:8055/auth/login/github/callback',
		},
		{
			purpose: 'link',
			reprompt: true,
			prompt: 'login',
			redirectUri: 'http://localhost:8055/users/me/identities/github/callback',
		},
		{
			purpose: 'register',
			reprompt: false,
			prompt: undefined,
			redirectUri: 'http://localhost:8055/users/register/github/callback',
		},
	] as const)('a $purpose flow, reprompt $reprompt, asks prompt $prompt', ({
		purpose,
		reprompt,
		prompt,
		redirectUri,
	}) => {
		new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
			},
		).generateAuthUrl('verifier', reprompt, purpose);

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

	test.each([
		{ purpose: 'login', prompt: 'none' },
		{ purpose: 'link', prompt: 'login' },
	] as const)('a $purpose flow under a params prompt asks $prompt (point 14 A)', ({
		purpose,
		prompt,
	}) => {
		new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				params: { prompt: 'none' },
			},
		).generateAuthUrl('verifier', false, purpose);

		expect(mockedDeps.authorizationUrl.mock.calls[0]![0].prompt)
			.toBe(prompt);
	});
});

describe('OAuth2AuthProtocol getIdentity with a verified email required', () => {
	test('a login of an unknown identity creates no user', async () => {
		knexTracker.on.select('directus_user_identities').response(undefined);

		await expect(new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				identifierKey: 'login',
				emailVerifiedKey: 'verified',
				allowPublicRegistration: true,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', linkUserId: null },
		))
			.rejects.toThrow(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[OAuth2] No user holds this identity of provider "github"',
		);

		expect(mockedDeps.readPublicRegistrationOrRefuse).not.toHaveBeenCalled();
		expect(mockedDeps.createOne).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('a known user login stores a verified email on its identity', async () => {
		knexTracker.on.select('"id" = ?').response({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		knexTracker.on.select('directus_user_identities').responseOnce({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		knexTracker.on.select('directus_user_identities').response(undefined);

		const knownIdentity = await new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				identifierKey: 'login',
				emailVerifiedKey: 'verified',
				syncUserInfo: true,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', linkUserId: null },
		);

		expect(knownIdentity).toEqual({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		expect(mockedDeps.updateOne).not.toHaveBeenCalled();

		expect(mockedDeps.updateIdentity.mock.calls).toEqual([[
			'identity-1',
			{
				provider_email: 'ada@example.com',
				user_info: {
					login: 'Ada',
					email: 'ada@example.com',
					groups: [],
					verified: true,
				},
				scope: 'email',
				auth_data: '{"refreshToken":"refresh"}',
			},
		]]);

		// Point 2 A: a login adds no other identity to the account
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
		expect(knexTracker.history.update).toEqual([]);
	});

	test('a known user login with an unverified email logs in', async () => {
		knexTracker.on.select('"id" = ?').response({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		knexTracker.on.select('directus_user_identities').responseOnce({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		knexTracker.on.select('directus_user_identities').response(undefined);
		mockedDeps.emailVerified = false;

		const knownIdentity = await new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				identifierKey: 'login',
				emailVerifiedKey: 'verified',
				syncUserInfo: true,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', linkUserId: null },
		);

		expect(knownIdentity).toEqual({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		expect(mockedDeps.updateOne).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();

		expect(mockedDeps.updateIdentity.mock.calls).toEqual([[
			'identity-1',
			{
				provider_email: 'ada@example.com',
				user_info: {
					login: 'Ada',
					email: 'ada@example.com',
					groups: [],
					verified: false,
				},
				scope: 'email',
				auth_data: '{"refreshToken":"refresh"}',
			},
		]]);

		expect(mockedDeps.logger.warn).not.toHaveBeenCalled();
	});

	test('an unverified email identifier logs no one in', async () => {
		mockedDeps.emailVerified = false;

		await expect(new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				identifierKey: 'id',
				emailVerifiedKey: 'verified',
				syncUserInfo: true,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'login', linkUserId: null },
		))
			.rejects.toThrow(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[OAuth2] Unverified email can\'t be the identifier for provider "github"',
		);

		expect(knexTracker.history.all).toEqual([]);
		expect(mockedDeps.updateOne).not.toHaveBeenCalled();
		expect(mockedDeps.updateIdentity).not.toHaveBeenCalled();
	});
});

describe('OAuth2AuthProtocol getIdentity to register', () => {
	test('a register with an unverified email creates no user', async () => {
		mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
			public_registration_role: null,
		});

		mockedDeps.emailVerified = false;

		await expect(new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				identifierKey: 'login',
				emailVerifiedKey: 'verified',
				allowPublicRegistration: true,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'register', linkUserId: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[OAuth2] Unverified email can\'t create a user for provider "github"',
		);

		expect(mockedDeps.createOne).not.toHaveBeenCalled();
	});

	test('a register without the key creates no user', async () => {
		mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
			public_registration_role: null,
		});

		await expect(new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				identifierKey: 'login',
				allowPublicRegistration: true,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'register', linkUserId: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[OAuth2] Unverified email can\'t create a user for provider "github"',
		);

		expect(mockedDeps.createOne).not.toHaveBeenCalled();
	});

	test('a register without an email creates the user', async () => {
		knexTracker.on.select('directus_user_identities').response({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
			public_registration_role: 'role-public',
		});

		mockedDeps.createOne.mockResolvedValue('user-1');
		mockedDeps.email = undefined;
		mockedDeps.emailVerified = undefined;

		const identity = await new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				identifierKey: 'login',
				emailVerifiedKey: 'verified',
				allowPublicRegistration: true,
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'register', linkUserId: null },
		);

		expect(identity).toEqual({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		expect(mockedDeps.oauthCallback).toHaveBeenCalledExactlyOnceWith(
			'http://localhost:8055/users/register/github/callback',
			{ code: 'code', state: 'state' },
			{ code_verifier: 'verifier', state: 'challenge' },
		);

		expect(mockedDeps.readPublicRegistrationOrRefuse).toHaveBeenCalledWith(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } },
			true,
		);

		expect(mockedDeps.createOne.mock.calls).toEqual([[{
			first_name: undefined,
			last_name: undefined,
			role: 'role-public',
			identities: [{
				kind: 'github',
				value: 'Ada',
				verified: true,
				primary: true,
				provider_email: null,
				auth_data: '{"refreshToken":"refresh"}',
				user_info: {
					login: 'Ada',
					groups: [],
				},
				scope: 'email',
			}],
		}]]);
	});

	test('a register creates the user when not required', async () => {
		knexTracker.on.select('directus_user_identities').responseOnce(undefined);

		knexTracker.on.select('directus_user_identities').response({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
			public_registration_role: 'role-public',
		});

		mockedDeps.createOne.mockResolvedValue('user-1');
		mockedDeps.emailVerified = false;

		const identity = await new OAuth2AuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'github',
				authorizeUrl: 'https://idp.example.com/authorize',
				accessUrl: 'https://idp.example.com/token',
				profileUrl: 'https://idp.example.com/profile',
				clientId: 'client-id',
				clientSecret: 'client-secret',
				identifierKey: 'login',
				requireVerifiedEmail: false,
				allowPublicRegistration: true,
				defaultRoleId: 'role-default',
			},
		).getIdentity(
			{ code: 'code', codeVerifier: 'verifier', state: 'state' },
			{ purpose: 'register', linkUserId: null },
		);

		expect(identity).toEqual({
			id: 'identity-1',
			user: 'user-1',
			kind: 'github',
			value: 'Ada',
		});

		expect(knexTracker.history.select[0]!.bindings).toEqual([
			'email',
			'ada@example.com',
			1,
		]);

		expect(mockedDeps.createOne.mock.calls).toEqual([[{
			first_name: undefined,
			last_name: undefined,
			role: 'role-default',
			identities: [{
				kind: 'github',
				value: 'Ada',
				verified: true,
				primary: true,
				provider_email: 'ada@example.com',
				auth_data: '{"refreshToken":"refresh"}',
				user_info: {
					login: 'Ada',
					email: 'ada@example.com',
					groups: [],
					verified: false,
				},
				scope: 'email',
			}],
		}]]);

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});
});
