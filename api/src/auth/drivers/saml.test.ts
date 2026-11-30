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
import { SAMLAuthDriver } from './saml.js';

const mockedDeps = vi.hoisted(() => {
	return {
		logger: { warn: vi.fn(), error: vi.fn() },
		createOne: vi.fn(),
		readOpenPublicRegistration: vi.fn(),
		createIdentity: vi.fn(),
		updateIdentity: vi.fn(),
	};
});

vi.mock('samlify', () => {
	return {
		setSchemaValidator: vi.fn(),
		ServiceProvider: vi.fn(() => ({})),
		IdentityProvider: vi.fn(() => ({})),
	};
});

vi.mock('@authenio/samlify-node-xmllint', () => ({}));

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
			return { createOne: mockedDeps.createOne };
		}),
		readOpenPublicRegistration: mockedDeps.readOpenPublicRegistration,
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
});

describe('SAMLAuthDriver getIdentity', () => {
	test('a first login of an unknown subject creates no user', async () => {
		knexTracker.on.select('directus_user_identities').response(undefined);

		const samlDriver = new SAMLAuthDriver(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'saml',
				requireVerifiedEmail: false,
				allowPublicRegistration: true,
				defaultRoleId: 'role-default',
				identifierKey: 'uid',
				emailKey: 'mail',
			},
		);

		await expect(samlDriver.getIdentity(
			{ uid: 'Ada', mail: 'ada@example.com' },
			{ purpose: 'login', linkUser: null },
		))
			.rejects.toThrow(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[SAML] No user holds this identity of provider "saml"',
		);

		expect(mockedDeps.readOpenPublicRegistration).not.toHaveBeenCalled();
		expect(mockedDeps.createOne).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('logs in a known user without touching their role', async () => {
		knexTracker.on.select('"id" = ?').response({
			id: 'identity-1',
			user: 'user-1',
			kind: 'saml',
			value: 'ada',
		});

		knexTracker.on.select('directus_user_identities').response({
			id: 'identity-1',
			user: 'user-1',
			kind: 'saml',
			value: 'ada',
		});

		const samlDriver = new SAMLAuthDriver(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'saml',
				allowPublicRegistration: true,
				defaultRoleId: 'role-default',
				identifierKey: 'uid',
			},
		);

		await expect(samlDriver.getIdentity(
			{ uid: 'Ada' },
			{ purpose: 'login', linkUser: null },
		)).resolves.toStrictEqual({
			id: 'identity-1',
			user: 'user-1',
			kind: 'saml',
			value: 'ada',
		});

		expect(mockedDeps.createOne).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();

		expect(mockedDeps.updateIdentity.mock.calls).toEqual([[
			'identity-1',
			{ email: null, user_info: { uid: 'Ada' }, scope: null },
		]]);
	});
});

describe('SAMLAuthDriver getIdentity to register', () => {
	test('creates the user with its SAML identity and the default role', async () => {
		mockedDeps.readOpenPublicRegistration.mockResolvedValue({
			public_registration_role: 'role-public',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		knexTracker.on.select('directus_user_identities').responseOnce(undefined);

		knexTracker.on.select('directus_user_identities').response({
			id: 'identity-1',
			user: 'user-1',
			kind: 'saml',
			value: 'ada',
		});

		mockedDeps.createOne.mockResolvedValue('user-1');

		const samlDriver = new SAMLAuthDriver(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'saml',
				requireVerifiedEmail: false,
				allowPublicRegistration: true,
				defaultRoleId: 'role-default',
				identifierKey: 'uid',
				emailKey: 'mail',
				givenNameKey: 'givenName',
				familyNameKey: 'sn',
			},
		);

		await expect(samlDriver.getIdentity(
			{ uid: 'Ada', mail: 'ada@example.com', givenName: 'Ada', sn: 'Lovelace' },
			{ purpose: 'register', linkUser: null },
		)).resolves.toEqual({
			id: 'identity-1',
			user: 'user-1',
			kind: 'saml',
			value: 'ada',
		});

		expect(mockedDeps.createOne.mock.calls).toEqual([[{
			first_name: 'Ada',
			last_name: 'Lovelace',
			role: 'role-default',
			identities: [{
				kind: 'saml',
				value: 'ada',
				verified: true,
				primary: true,
				email: 'ada@example.com',
				auth_data: null,
				user_info: {
					uid: 'Ada',
					mail: 'ada@example.com',
					givenName: 'Ada',
					sn: 'Lovelace',
				},
				scope: null,
			}],
		}]]);

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('a verified email required registers no user', async () => {
		mockedDeps.readOpenPublicRegistration.mockResolvedValue({
			public_registration_role: 'role-public',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		await expect(new SAMLAuthDriver(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'saml',
				allowPublicRegistration: true,
				defaultRoleId: 'role-default',
				identifierKey: 'uid',
				emailKey: 'mail',
			},
		).getIdentity(
			{ uid: 'Ada', mail: 'ada@example.com' },
			{ purpose: 'register', linkUser: null },
		)).rejects.toThrow(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[SAML] Unverified email can\'t create a user for provider "saml"',
		);

		expect(mockedDeps.createOne).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});
});

describe('createSAMLAuthRouter /logout', () => {
	test('ends the session of its cookie and clears it', async () => {
		const { getAuthProvider } = await import('../../auth.js');

		const {
			AuthenticationService,
		} = await import('../../services/authentication.js');

		const { SESSION_COOKIE_OPTIONS } = await import('../../constants.js');
		const { createSAMLAuthRouter } = await import('./saml.js');
		const logout = vi.fn();

		// as any: provider and service stubs carry only what the route calls
		vi.mocked(getAuthProvider).mockReturnValue({
			sp: {
				createLogoutRequest: vi.fn(() => {
					return { context: 'https://idp.example.com/logout' };
				}),
			},
			idp: {},
		} as any);

		vi.mocked(AuthenticationService).mockImplementation(function () {
			return { logout } as any;
		});

		const clearCookie = vi.fn();
		const redirect = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await createSAMLAuthRouter('saml').stack.find(
			(l: any) => l.route?.path === '/logout' && l.route.methods['post'],
		)!.route!.stack[0]!.handle(
			{
				body: {},
				cookies: { directus_session_token: 'session-token' },
				schema: {},
			} as any,
			{ clearCookie, redirect } as any,
			vi.fn(),
		);

		expect(logout).toHaveBeenCalledWith('session-token');

		expect(clearCookie).toHaveBeenCalledWith(
			'directus_session_token',
			SESSION_COOKIE_OPTIONS,
		);

		expect(redirect).toHaveBeenCalledWith('https://idp.example.com/logout');
	});
});

describe('createSAMLAuthRouter /acs', () => {
	afterEach(async () => {
		const { useEnv } = await import('@directus/env');

		delete useEnv()['AUTH_SAML_MODE'];
	});

	test('sets the refresh cookie of a cookie-mode login', async () => {
		const { useEnv } = await import('@directus/env');
		const { getAuthProvider } = await import('../../auth.js');

		const {
			AuthenticationService,
		} = await import('../../services/authentication.js');

		const { REFRESH_COOKIE_OPTIONS } = await import('../../constants.js');
		const { createSAMLAuthRouter } = await import('./saml.js');

		useEnv()['AUTH_SAML_MODE'] = 'cookie';

		// as any: provider and service stubs carry only what the route calls
		vi.mocked(getAuthProvider).mockReturnValue({
			sp: {
				parseLoginResponse: vi.fn(async () => {
					return { extract: { attributes: {} } };
				}),
			},
			idp: {},
		} as any);

		vi.mocked(AuthenticationService).mockImplementation(function () {
			return {
				login: vi.fn(async () => {
					return {
						accessToken: 'access-token',
						refreshToken: 'refresh-token',
						expires: 900_000,
					};
				}),
			} as any;
		});

		const cookie = vi.fn();
		const redirect = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await createSAMLAuthRouter('saml').stack.find(
			(l: any) => l.route?.path === '/acs' && l.route.methods['post'],
		)!.route!.stack[1]!.handle(
			{
				body: { RelayState: 'https://app.example.com/' },
				schema: {},
			} as any,
			{ cookie, redirect, locals: {} } as any,
			vi.fn(),
		);

		expect(cookie).toHaveBeenCalledWith(
			'directus_refresh_token',
			'refresh-token',
			REFRESH_COOKIE_OPTIONS,
		);

		expect(redirect).toHaveBeenCalledWith('https://app.example.com/');
	});
});
