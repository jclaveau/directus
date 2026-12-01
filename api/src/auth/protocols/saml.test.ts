import { InvalidCredentialsError } from '@directus/errors';
import jwt from 'jsonwebtoken';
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
import { verifyJWT } from '../../utils/jwt.js';
import { SAMLAuthProtocol } from './saml.js';

const mockedDeps = vi.hoisted(() => {
	return {
		logger: { warn: vi.fn(), error: vi.fn() },
		createOne: vi.fn(),
		readPublicRegistrationOrRefuse: vi.fn(),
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
vi.mock('../../utils/jwt.js', () => ({ verifyJWT: vi.fn() }));

vi.mock('node:crypto', async (importOriginal) => {
	return {
		...await importOriginal<typeof import('node:crypto')>(),
		randomBytes: vi.fn(() => Buffer.from('abc')),
	};
});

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
});

describe('SAMLAuthProtocol getIdentity', () => {
	test('a first login of an unknown subject creates no user', async () => {
		knexTracker.on.select('directus_user_identities').response(undefined);

		const samlProtocol = new SAMLAuthProtocol(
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

		await expect(samlProtocol.getIdentity(
			{ uid: 'Ada', mail: 'ada@example.com' },
			{ purpose: 'login', linkUserId: null },
		))
			.rejects.toThrow(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'[SAML] No user holds this identity of provider "saml"',
		);

		expect(mockedDeps.readPublicRegistrationOrRefuse).not.toHaveBeenCalled();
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

		const samlProtocol = new SAMLAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				provider: 'saml',
				allowPublicRegistration: true,
				defaultRoleId: 'role-default',
				identifierKey: 'uid',
			},
		);

		await expect(samlProtocol.getIdentity(
			{ uid: 'Ada' },
			{ purpose: 'login', linkUserId: null },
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
			{ provider_email: null, user_info: { uid: 'Ada' }, scope: null },
		]]);
	});
});

describe('SAMLAuthProtocol getIdentity to register', () => {
	test('creates the user with its SAML identity and the default role', async () => {
		mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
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

		const samlProtocol = new SAMLAuthProtocol(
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

		await expect(samlProtocol.getIdentity(
			{ uid: 'Ada', mail: 'ada@example.com', givenName: 'Ada', sn: 'Lovelace' },
			{ purpose: 'register', linkUserId: null },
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
				provider_email: 'ada@example.com',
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
		mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
			public_registration_role: 'role-public',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		await expect(new SAMLAuthProtocol(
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
			{ purpose: 'register', linkUserId: null },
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

describe('createSAMLAuthRouter / (point 29.2 A)', () => {
	test('a link start signs its flow cookie, the nonce its RelayState', async () => {
		const { getAuthProvider } = await import('../../auth.js');
		const { createSAMLAuthRouter } = await import('./saml.js');

		// as any: the provider stub carries only what the route calls
		vi.mocked(getAuthProvider).mockReturnValue({
			sp: {
				createLoginRequest: vi.fn(() => {
					return {
						id: 'request-1',
						context: 'https://idp.example.com/sso?SAMLRequest=x',
					};
				}),
			},
			idp: {},
		} as any);

		const signFlow = vi.spyOn(jwt, 'sign')
			.mockReturnValueOnce('flow-token' as any);

		const cookie = vi.fn();
		const redirect = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await createSAMLAuthRouter('saml', 'link').stack.find(
			(l: any) => l.route?.path === '/' && l.route.methods['get'],
		)!.route!.stack[0]!.handle(
			{
				query: {},
				accountability: { user: 'user-1' },
				token: 'session-token',
				cookies: { directus_session_token: 'session-token' },
			} as any,
			{ cookie, redirect } as any,
			vi.fn(),
		);

		expect(signFlow).toHaveBeenCalledWith(
			{
				purpose: 'link',
				linkUserId: 'user-1',
				redirect: null,
				requestId: 'request-1',
				nonce: 'YWJj',
			},
			expect.any(String),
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

	test('a link router mounts its start alone', async () => {
		const { createSAMLAuthRouter } = await import('./saml.js');

		expect(createSAMLAuthRouter('saml', 'link').stack.map((l: any) => {
			return l.route?.path;
		})).toStrictEqual(['/']);
	});
});

describe('createSAMLAuthRouter /acs (point 29.2 A)', () => {
	test('links the identity to the account its flow cookie names', async () => {
		const { getAuthProvider } = await import('../../auth.js');
		const { createSAMLAuthRouter } = await import('./saml.js');

		vi.mocked(verifyJWT).mockReturnValueOnce({
			purpose: 'link',
			linkUserId: 'user-1',
			redirect: null,
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		const getIdentity = vi.fn(async () => ({ id: 'identity-1' }));

		// as any: the provider stub carries only what the route calls
		vi.mocked(getAuthProvider).mockReturnValue({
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
		} as any);

		const clearCookie = vi.fn();
		const locals: Record<string, unknown> = {};
		const next = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await createSAMLAuthRouter('saml').stack.find(
			(l: any) => l.route?.path === '/acs' && l.route.methods['post'],
		)!.route!.stack[1]!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.link': 'flow-token' },
				schema: {},
			} as any,
			{ clearCookie, locals } as any,
			next,
		);

		expect(getIdentity).toHaveBeenCalledWith(
			{ uid: 'ada' },
			{ purpose: 'link', linkUserId: 'user-1' },
		);

		expect(clearCookie).toHaveBeenCalledWith('saml.saml.link', {
			httpOnly: true,
			sameSite: 'none',
			secure: true,
		});

		expect(locals).toStrictEqual({ payload: { data: { id: 'identity-1' } } });
		expect(next).toHaveBeenCalledWith();
	});

	test('refuses an answer to another request than its flow\'s', async () => {
		const { getAuthProvider } = await import('../../auth.js');
		const { createSAMLAuthRouter } = await import('./saml.js');

		vi.mocked(verifyJWT).mockReturnValueOnce({
			purpose: 'link',
			linkUserId: 'user-1',
			redirect: null,
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		const getIdentity = vi.fn();

		// as any: the provider stub carries only what the route calls
		vi.mocked(getAuthProvider).mockReturnValue({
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
		} as any);

		const next = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await createSAMLAuthRouter('saml').stack.find(
			(l: any) => l.route?.path === '/acs' && l.route.methods['post'],
		)!.route!.stack[1]!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.link': 'flow-token' },
				schema: {},
			} as any,
			{ clearCookie: vi.fn(), locals: {} } as any,
			next,
		);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(getIdentity).not.toHaveBeenCalled();
	});

	test('only logs in an answer whose nonce no cookie holds', async () => {
		const { getAuthProvider } = await import('../../auth.js');

		const {
			AuthenticationService,
		} = await import('../../services/authentication.js');

		const { createSAMLAuthRouter } = await import('./saml.js');

		// as any: the provider stub carries only what the route calls
		vi.mocked(getAuthProvider).mockReturnValue({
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
		} as any);

		const login = vi.fn(async () => {
			throw new InvalidCredentialsError();
		});

		vi.mocked(AuthenticationService).mockImplementation(function () {
			return { login } as any;
		});

		const redirect = vi.fn();
		const next = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await createSAMLAuthRouter('saml').stack.find(
			(l: any) => l.route?.path === '/acs' && l.route.methods['post'],
		)!.route!.stack[1]!.handle(
			{ body: { RelayState: 'YWJj' }, cookies: {}, schema: {} } as any,
			{ redirect, locals: {} } as any,
			next,
		);

		expect(login).toHaveBeenCalledWith(
			'saml',
			{ uid: 'ada' },
			{ session: true, purpose: 'login' },
		);

		expect(next).toHaveBeenCalledWith(new InvalidCredentialsError());
		expect(redirect).not.toHaveBeenCalled();
	});

	test('registers the account of a register flow', async () => {
		const { getAuthProvider } = await import('../../auth.js');

		const {
			AuthenticationService,
		} = await import('../../services/authentication.js');

		const { createSAMLAuthRouter } = await import('./saml.js');

		vi.mocked(verifyJWT).mockReturnValueOnce({
			purpose: 'register',
			linkUserId: null,
			redirect: '/admin/users/me',
			requestId: 'request-1',
			nonce: 'YWJj',
		});

		// as any: the provider stub carries only what the route calls
		vi.mocked(getAuthProvider).mockReturnValue({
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
		} as any);

		const login = vi.fn(async () => {
			return {
				accessToken: 'access-token',
				refreshToken: 'refresh-token',
				expires: 900_000,
			};
		});

		vi.mocked(AuthenticationService).mockImplementation(function () {
			return { login } as any;
		});

		const redirect = vi.fn();

		// as any: request and response stubs carry only what the handler reads
		await createSAMLAuthRouter('saml').stack.find(
			(l: any) => l.route?.path === '/acs' && l.route.methods['post'],
		)!.route!.stack[1]!.handle(
			{
				body: { RelayState: 'YWJj' },
				cookies: { 'saml.saml.register': 'flow-token' },
				schema: {},
			} as any,
			{ clearCookie: vi.fn(), cookie: vi.fn(), redirect, locals: {} } as any,
			vi.fn(),
		);

		expect(login).toHaveBeenCalledWith(
			'saml',
			{ uid: 'ada' },
			{ session: true, purpose: 'register' },
		);

		expect(redirect).toHaveBeenCalledWith('/admin/users/me');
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
					return {
						extract: {
							attributes: {},
							response: { inResponseTo: 'request-1' },
						},
					};
				}),
			},
			idp: {},
		} as any);

		vi.mocked(verifyJWT).mockReturnValueOnce({
			purpose: 'login',
			linkUserId: null,
			redirect: 'https://app.example.com/',
			requestId: 'request-1',
			nonce: 'YWJj',
		});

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
			REFRESH_COOKIE_OPTIONS,
		);

		expect(redirect).toHaveBeenCalledWith('https://app.example.com/');
	});
});
