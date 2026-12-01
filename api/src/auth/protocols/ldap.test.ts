import {
	ForbiddenError,
	HitRateLimitError,
	InvalidCredentialsError,
	InvalidPayloadError,
	InvalidAuthProviderConfigError,
	InvalidProviderError,
	RecordNotUniqueError,
	ServiceUnavailableError,
	UnexpectedResponseError,
} from '@directus/errors';
import knex, { type Knex } from 'knex';
import { MockClient, createTracker, type Tracker } from 'knex-mock-client';
import ldap from 'ldapjs';
import { EventEmitter } from 'node:events';
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	onTestFinished,
	test,
	vi,
} from 'vitest';
import {
	REFRESH_COOKIE_OPTIONS,
	SESSION_COOKIE_OPTIONS,
} from '../../constants.js';
import { getAuthProvider } from '../../auth.js';
import emitter from '../../emitter.js';
import { ItemsService } from '../../services/items.js';
import { createLDAPAuthRouter, LDAPAuthProtocol } from './ldap.js';

const mockedDeps = vi.hoisted(() => {
	return {
		ldapClient: {
			on: vi.fn(),
			search: vi.fn(),
			bind: vi.fn(),
			destroy: vi.fn(),
		},
		logger: { warn: vi.fn(), error: vi.fn() },
		updateOne: vi.fn(),
		createOne: vi.fn(),
		readPublicRegistrationOrRefuse: vi.fn(),
		readSettings: vi.fn(),
		createIdentity: vi.fn(),
		updateIdentity: vi.fn(),
		login: vi.fn(),
	};
});

vi.mock('ldapjs', async (importOriginal) => {
	const actualLdap = await importOriginal<{ default: object }>();

	return {
		default: {
			...actualLdap.default,
			createClient: vi.fn(() => mockedDeps.ldapClient),
		},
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
			return { updateOne: mockedDeps.updateOne, createOne: mockedDeps.createOne };
		}),
		readPublicRegistrationOrRefuse: mockedDeps.readPublicRegistrationOrRefuse,
	};
});

vi.mock('../../services/settings.js', () => {
	return {
		SettingsService: vi.fn(function () {
			return { readSingleton: mockedDeps.readSettings };
		}),
	};
});

vi.mock('../../utils/stall.js', () => ({ stall: vi.fn() }));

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

vi.mock('../../utils/transaction.js', async (importOriginal) => {
	return {
		...await importOriginal<object>(),
		transaction: vi.fn((trxKnex, runInTransaction) => runInTransaction(trxKnex)),
	};
});

vi.mock('../../services/authentication.js', () => {
	return {
		AuthenticationService: vi.fn(function () {
			return { login: mockedDeps.login };
		}),
	};
});

vi.mock('../../middleware/respond.js', () => ({ respond: vi.fn() }));

vi.mock('../../auth.js', () => ({ getAuthProvider: vi.fn() }));

type SearchEvent = [string, unknown?];

/** Answer the next `client.search` with these response events, in order. */
function replySearch(...searchEvents: SearchEvent[]) {
	mockedDeps.ldapClient.search.mockImplementationOnce(
		(_baseDn: string, _searchOptions: unknown, searchCallback: any) => {
			const searchResponse = new EventEmitter();
			searchCallback(null, searchResponse);

			for (const [eventName, eventPayload] of searchEvents) {
				searchResponse.emit(eventName, eventPayload);
			}
		},
	);
}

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

	mockedDeps.readSettings.mockResolvedValue({ auth_login_attempts: null });
});

afterEach(() => {
	knexTracker.reset();
	vi.resetAllMocks();
});

describe('LDAPAuthProtocol constructor', () => {
	test('refuses a config without bindDn', () => {
		expect(() => {
			return new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);
		}).toThrow(new InvalidAuthProviderConfigError({ provider: 'ldap' }));

		expect(mockedDeps.logger.error).toHaveBeenCalledWith('Invalid provider config');
	});

	test('refuses a config without bindPassword', () => {
		expect(() => {
			return new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);
		}).toThrow(new InvalidAuthProviderConfigError({ provider: 'ldap' }));
	});

	test('refuses a config without userDn', () => {
		expect(() => {
			return new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);
		}).toThrow(new InvalidAuthProviderConfigError({ provider: 'ldap' }));
	});

	test('refuses a config without provider', () => {
		expect(() => {
			return new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					clientUrl: 'ldap://ldap.example',
				},
			);
		}).toThrow(new InvalidAuthProviderConfigError({ provider: undefined as any }));
	});

	test('refuses a config with neither clientUrl nor socketPath', () => {
		expect(() => {
			return new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					client: { timeout: 5 },
				},
			);
		}).toThrow(new InvalidAuthProviderConfigError({ provider: 'ldap' }));
	});

	test('accepts a socketPath client in place of clientUrl', () => {
		new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				client: { socketPath: '/run/ldap.sock' },
			},
		);

		expect(ldap.createClient).toHaveBeenCalledWith({
			url: undefined,
			reconnect: true,
			socketPath: '/run/ldap.sock',
		});
	});

	test('ignores a client config that is not an object', () => {
		new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
				client: 'not-an-object',
			},
		);

		expect(ldap.createClient).toHaveBeenCalledWith({
			url: 'ldap://ldap.example',
			reconnect: true,
		});
	});

	test('logs a bind client error as a warning', () => {
		new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		expect(mockedDeps.ldapClient.on).toHaveBeenCalledWith(
			'error',
			expect.any(Function),
		);

		mockedDeps.ldapClient.on.mock.calls[0]![1]('connection reset');

		expect(mockedDeps.logger.warn).toHaveBeenCalledWith('connection reset');
	});
});

describe('LDAPAuthProtocol.getIdentity', () => {
	test('refuses a payload without identifier', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		await expect(ldapProtocol.getIdentity(
			{},
			{ purpose: 'login', linkUserId: null },
		)).rejects.toStrictEqual(
			new InvalidCredentialsError(),
		);
	});

	describe('bind user healthcheck', () => {
		test('reports a rejected bind user search as invalid credentials', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			mockedDeps.ldapClient.search.mockImplementationOnce(
				(_baseDn: string, _searchOptions: unknown, searchCallback: any) => {
					searchCallback(new ldap.InvalidCredentialsError('bad bind'));
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.ldapClient.search).toHaveBeenCalledWith(
				'cn=admin',
				{},
				expect.any(Function),
			);
		});

		test('reports any other search failure as ldap unavailable', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			mockedDeps.ldapClient.search.mockImplementationOnce(
				(_baseDn: string, _searchOptions: unknown, searchCallback: any) => {
					searchCallback(new ldap.BusyError('server busy'));
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new ServiceUnavailableError({
					service: 'ldap',
					reason: 'Service returned unexpected error: server busy',
				}));
		});

		test('maps inappropriate authentication to invalid credentials', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			mockedDeps.ldapClient.search.mockImplementationOnce(
				(_baseDn: string, _searchOptions: unknown, searchCallback: any) => {
					searchCallback(new ldap.InappropriateAuthenticationError('anon'));
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new InvalidCredentialsError());
		});

		test('maps insufficient access rights to invalid credentials', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			mockedDeps.ldapClient.search.mockImplementationOnce(
				(_baseDn: string, _searchOptions: unknown, searchCallback: any) => {
					searchCallback(new ldap.InsufficientAccessRightsError('no read'));
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new InvalidCredentialsError());
		});

		test('refuses when the bind user cannot read its own record', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['end', { status: 32 }]);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new UnexpectedResponseError());

			expect(mockedDeps.logger.warn).toHaveBeenCalledWith(
				'[LDAP] Failed to find bind user record',
			);
		});

		test('refuses when the bind search ends without a result', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['end', null]);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new UnexpectedResponseError());
		});

		test('lets a successful bind search end before its entry', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['end', { status: 0 }], ['searchEntry']);
			replySearch(['end']);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.ldapClient.search).toHaveBeenCalledTimes(2);
			expect(mockedDeps.logger.warn).not.toHaveBeenCalled();
		});

		test('rebinds after a search error, then looks the user up', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['error', new Error('connection lost')]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			replySearch(['end']);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.ldapClient.bind).toHaveBeenCalledWith(
				'cn=admin',
				'secret',
				expect.any(Function),
			);

			expect(mockedDeps.ldapClient.search).toHaveBeenCalledTimes(2);
		});

		test('reports a rebind with bad credentials as an invalid config', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'wrong',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['error', new Error('connection lost')]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) =>
					bindCallback(new ldap.InvalidCredentialsError('bad bind')),
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(
					new InvalidAuthProviderConfigError({ provider: 'ldap' }),
				);

			expect(mockedDeps.logger.warn).toHaveBeenCalledWith('Invalid bind user');
		});

		test('reports any other rebind failure as ldap unavailable', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['error', new Error('connection lost')]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) =>
					bindCallback(new ldap.UnavailableError('down')),
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new ServiceUnavailableError({
					service: 'ldap',
					reason: 'Service returned unexpected error: down',
				}));
		});
	});

	describe('user lookup', () => {
		test('searches one level under userDn by cn by default', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);
			replySearch(['end']);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.ldapClient.search).toHaveBeenLastCalledWith(
				'ou=users,dc=example',
				{
					filter: expect.objectContaining({
						attribute: 'cn',
						value: 'jdoe',
					}),
					scope: 'one',
					attributes: ['uid', 'givenName', 'sn', 'mail', 'userAccountControl'],
				},
				expect.any(Function),
			);
		});

		test('searches with the configured attributes and scope', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					userAttribute: 'uid',
					userScope: 'sub',
					firstNameAttribute: 'first',
					lastNameAttribute: 'last',
					mailAttribute: 'email',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);
			replySearch(['end']);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.ldapClient.search).toHaveBeenLastCalledWith(
				'ou=users,dc=example',
				{
					filter: expect.objectContaining({
						attribute: 'uid',
						value: 'jdoe',
					}),
					scope: 'sub',
					attributes: ['uid', 'first', 'last', 'email', 'userAccountControl'],
				},
				expect.any(Function),
			);
		});

		test('refuses when the user search is rejected', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			mockedDeps.ldapClient.search.mockImplementationOnce(
				(_baseDn: string, _searchOptions: unknown, searchCallback: any) => {
					searchCallback(new ldap.BusyError('server busy'));
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new ServiceUnavailableError({
					service: 'ldap',
					reason: 'Service returned unexpected error: server busy',
				}));
		});

		test('refuses when the user search errors midway', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);
			replySearch(['error', new Error('size limit')]);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new ServiceUnavailableError({
					service: 'ldap',
					reason: 'Service returned unexpected error: size limit',
				}));
		});
	});

	describe('existing user', () => {
		test('updates nothing but the identity when nothing syncs', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: {
					objectName: 'cn=jdoe,ou=users,dc=example',
					attributes: [],
				},
			}]);

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-1',
				kind: 'ldap',
				value: 'cn=jdoe,ou=users,dc=example',
			});

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			)).resolves.toStrictEqual({
				id: 'identity-1',
				user: 'user-1',
				kind: 'ldap',
				value: 'cn=jdoe,ou=users,dc=example',
			});

			expect(vi.mocked(emitter.emitFilter).mock.calls).toStrictEqual([[
				'auth.update',
				{},
				{
					identifier: 'cn=jdoe,ou=users,dc=example',
					provider: 'ldap',
					providerPayload: {
						userInfo: {
							dn: 'cn=jdoe,ou=users,dc=example',
							userAccountControl: 0,
						},
						userRole: undefined,
					},
				},
				{
					database: mockedKnex,
					schema: { collections: {}, relations: [] },
					accountability: null,
				},
			]]);

			expect(mockedDeps.updateOne).not.toHaveBeenCalled();
			expect(mockedDeps.createOne).not.toHaveBeenCalled();

			expect(ItemsService).toHaveBeenCalledWith('directus_user_identities', {
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				accountability: null,
			});

			expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
				'identity-1',
				{
					provider_email: null,
					user_info: {
						dn: 'cn=jdoe,ou=users,dc=example',
						userAccountControl: 0,
					},
					scope: null,
				},
			]]);

			expect(mockedDeps.createIdentity).not.toHaveBeenCalled();

			expect(knexTracker.history.select[0]!.bindings).toEqual([
				'ldap',
				'cn=jdoe,ou=users,dc=example',
				1,
			]);
		});

		test('matches the stored identifier case-insensitively', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'CN=JDoe,OU=Users,DC=Example', attributes: [] },
			}]);

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-1',
			});

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(knexTracker.history.select[0]!.sql).toBe(
				'select * from "directus_user_identities" '
				+ 'where "kind" = ? and LOWER("value") = ? limit ?',
			);

			expect(knexTracker.history.select[0]!.bindings).toEqual([
				'ldap',
				'cn=jdoe,ou=users,dc=example',
				1,
			]);
		});

		test('syncs the user info read from LDAP when syncUserInfo is on', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					syncUserInfo: true,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: {
					objectName: 'cn=jdoe,ou=users,dc=example',
					attributes: [
						{ type: 'givenName', values: ['John'] },
						{ type: 'sn', values: ['Doe'] },
						{ type: 'mail', values: ['john@example.com', 'jd@example.com'] },
						{ type: 'uid', values: ['jdoe'] },
						{ type: 'userAccountControl', values: ['512'] },
					],
				},
			}]);

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-1',
			});

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			)).resolves.toStrictEqual({
				id: 'identity-1',
				user: 'user-1',
			});

			expect(vi.mocked(emitter.emitFilter).mock.calls[0]![1]).toStrictEqual({
				first_name: 'John',
				last_name: 'Doe',
				email: 'john@example.com',
			});

			expect(mockedDeps.updateOne.mock.calls).toStrictEqual([[
				'user-1',
				{ first_name: 'John', last_name: 'Doe' },
			]]);

			expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
				'identity-1',
				{
					provider_email: 'john@example.com',
					user_info: {
						dn: 'cn=jdoe,ou=users,dc=example',
						userAccountControl: 512,
						firstName: 'John',
						lastName: 'Doe',
						email: 'john@example.com',
						uid: 'jdoe',
					},
					scope: null,
				},
			]]);

			// Point 2 A: an SSO login never adds an email identity
			expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
			expect(knexTracker.history.update).toStrictEqual([]);

			expect(vi.mocked(emitter.emitFilter).mock.calls[0]![2]).toEqual({
				identifier: 'cn=jdoe,ou=users,dc=example',
				provider: 'ldap',
				providerPayload: {
					userInfo: {
						dn: 'cn=jdoe,ou=users,dc=example',
						userAccountControl: 512,
						firstName: 'John',
						lastName: 'Doe',
						email: 'john@example.com',
						uid: 'jdoe',
					},
					userRole: undefined,
				},
			});
		});

		test('updates with what the auth.update hook returns', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-1',
			});

			vi.mocked(emitter.emitFilter).mockResolvedValueOnce({
				title: 'Engineer',
			});

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(mockedDeps.updateOne.mock.calls).toStrictEqual([[
				'user-1',
				{ title: 'Engineer' },
			]]);
		});

		test('syncs the role of the first matching LDAP group', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					groupDn: 'ou=groups,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			replySearch(
				['searchEntry', {
					pojo: { attributes: [{ type: 'cn', values: ['Editors'] }] },
				}],
				['searchEntry', {
					pojo: { attributes: [{ type: 'cn', values: ['Ops', 'Admins'] }] },
				}],
				['searchEntry', { pojo: { attributes: [] } }],
				['end'],
			);

			knexTracker.on.select('directus_roles').response({ id: 'role-editor' });

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-1',
			});

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			)).resolves.toStrictEqual({
				id: 'identity-1',
				user: 'user-1',
			});

			expect(mockedDeps.ldapClient.search).toHaveBeenNthCalledWith(
				3,
				'ou=groups,dc=example',
				{
					filter: expect.objectContaining({
						attribute: 'member',
						value: 'cn=jdoe,ou=users,dc=example',
					}),
					scope: 'one',
					attributes: ['cn'],
				},
				expect.any(Function),
			);

			expect(knexTracker.history.select[0]!.sql).toBe(
				'select "id" from "directus_roles" '
				+ 'where LOWER("name") IN (?,?,?) limit ?',
			);

			expect(knexTracker.history.select[0]!.bindings).toEqual([
				'editors',
				'ops',
				'admins',
				1,
			]);

			expect(mockedDeps.updateOne.mock.calls).toStrictEqual([[
				'user-1',
				{ role: 'role-editor' },
			]]);
		});

		test('matches groups by uid when groupAttribute is memberUid', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					groupDn: 'ou=groups,dc=example',
					groupAttribute: 'memberUid',
					groupScope: 'sub',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: {
					objectName: 'cn=jdoe,ou=users,dc=example',
					attributes: [{ type: 'uid', values: ['jdoe'] }],
				},
			}]);

			replySearch(['end']);

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-1',
			});

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(mockedDeps.ldapClient.search).toHaveBeenNthCalledWith(
				3,
				'ou=groups,dc=example',
				{
					filter: expect.objectContaining({
						attribute: 'memberUid',
						value: 'jdoe',
					}),
					scope: 'sub',
					attributes: ['cn'],
				},
				expect.any(Function),
			);
		});

		test('matches memberUid groups by dn when the user has no uid', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					groupDn: 'ou=groups,dc=example',
					groupAttribute: 'memberUid',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			replySearch(['end']);

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-1',
			});

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(mockedDeps.ldapClient.search).toHaveBeenNthCalledWith(
				3,
				'ou=groups,dc=example',
				{
					filter: expect.objectContaining({
						attribute: 'memberUid',
						value: 'cn=jdoe,ou=users,dc=example',
					}),
					scope: 'one',
					attributes: ['cn'],
				},
				expect.any(Function),
			);
		});

		test('falls back to defaultRoleId when no group matches', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					groupDn: 'ou=groups,dc=example',
					defaultRoleId: 'role-default',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			replySearch(['end']);

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-1',
			});

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(knexTracker.history.select).toHaveLength(3);

			expect(knexTracker.history.select[0]!.sql).toBe(
				'select * from "directus_user_identities" '
				+ 'where "kind" = ? and LOWER("value") = ? limit ?',
			);

			expect(knexTracker.history.select[1]!.sql).toBe(
				'select "id" from "directus_user_identities" where "user" = ?'
				+ ' order by "date_created" asc, "id" asc limit ?',
			);

			expect(knexTracker.history.select[2]!.sql).toBe(
				'select * from "directus_user_identities" where "id" = ? limit ?',
			);

			expect(mockedDeps.updateOne.mock.calls).toStrictEqual([[
				'user-1',
				{ role: 'role-default' },
			]]);
		});

		test('clears the role when no group matches and no default exists', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					groupDn: 'ou=groups,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			replySearch(['end']);

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-1',
			});

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(mockedDeps.updateOne.mock.calls).toStrictEqual([[
				'user-1',
				{ role: null },
			]]);
		});

		test('refuses when the group search is rejected', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					groupDn: 'ou=groups,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.search.mockImplementationOnce(
				(_baseDn: string, _searchOptions: unknown, searchCallback: any) => {
					searchCallback(new ldap.BusyError('server busy'));
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new ServiceUnavailableError({
					service: 'ldap',
					reason: 'Service returned unexpected error: server busy',
				}));

			expect(mockedDeps.updateOne).not.toHaveBeenCalled();
		});

		test('refuses when the group search errors midway', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					groupDn: 'ou=groups,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			replySearch(['error', new Error('size limit')]);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new ServiceUnavailableError({
					service: 'ldap',
					reason: 'Service returned unexpected error: size limit',
				}));
		});
	});

	describe('new user', () => {
		test('a login of an unknown DN creates no user', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
					allowPublicRegistration: true,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			knexTracker.on.select('directus_user_identities').response(undefined);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			))
				.rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
				'[LDAP] No user holds this identity of provider "ldap"',
			);

			expect(mockedDeps.readPublicRegistrationOrRefuse).not.toHaveBeenCalled();
			expect(emitter.emitFilter).not.toHaveBeenCalled();
			expect(mockedDeps.createOne).not.toHaveBeenCalled();
			expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
		});
	});

	describe('registering', () => {
		test('binds as the user, then creates it from LDAP info', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					groupDn: 'ou=groups,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: {
					objectName: 'cn=jdoe,ou=users,dc=example',
					attributes: [
						{ type: 'givenName', values: ['John'] },
						{ type: 'sn', values: ['Doe'] },
						{ type: 'mail', values: ['john@example.com'] },
					],
				},
			}]);

			replySearch(
				['searchEntry', {
					pojo: { attributes: [{ type: 'cn', values: ['Editors'] }] },
				}],
				['end'],
			);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
				public_registration_role: 'role-public',
				public_registration_verify_email: false,
				public_registration_email_filter: null,
			});

			knexTracker.on.select('directus_roles').response({ id: 'role-editor' });
			knexTracker.on.select('directus_user_identities').responseOnce(undefined);

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-new',
			});

			mockedDeps.createOne.mockResolvedValueOnce('user-new');

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			)).resolves.toStrictEqual({ id: 'identity-1', user: 'user-new' });

			expect(mockedDeps.ldapClient.bind).toHaveBeenCalledWith(
				'cn=jdoe,ou=users,dc=example',
				'pw',
				expect.any(Function),
			);

			const registrationContext = {
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
			};

			expect(mockedDeps.readPublicRegistrationOrRefuse.mock.calls).toStrictEqual([
				[registrationContext, undefined],
				[registrationContext, undefined],
			]);

			expect(vi.mocked(emitter.emitFilter).mock.calls).toStrictEqual([[
				'auth.create',
				{
					provider: 'ldap',
					first_name: 'John',
					last_name: 'Doe',
					email: 'john@example.com',
					external_identifier: 'cn=jdoe,ou=users,dc=example',
					role: 'role-editor',
				},
				{
					identifier: 'cn=jdoe,ou=users,dc=example',
					provider: 'ldap',
					providerPayload: {
						userInfo: {
							dn: 'cn=jdoe,ou=users,dc=example',
							userAccountControl: 0,
							firstName: 'John',
							lastName: 'Doe',
							email: 'john@example.com',
						},
						userRole: { id: 'role-editor' },
					},
				},
				{
					database: mockedKnex,
					schema: { collections: {}, relations: [] },
					accountability: null,
				},
			]]);

			expect(knexTracker.history.select[1]!.bindings).toEqual([
				'email',
				'john@example.com',
				1,
			]);

			expect(mockedDeps.createOne.mock.calls).toStrictEqual([[{
				first_name: 'John',
				last_name: 'Doe',
				role: 'role-editor',
				identities: [{
					kind: 'ldap',
					value: 'cn=jdoe,ou=users,dc=example',
					verified: true,
					primary: true,
					provider_email: 'john@example.com',
					auth_data: null,
					user_info: {
						dn: 'cn=jdoe,ou=users,dc=example',
						userAccountControl: 0,
						firstName: 'John',
						lastName: 'Doe',
						email: 'john@example.com',
					},
					scope: null,
				}],
			}]]);

			expect(knexTracker.history.select[2]!.bindings).toEqual([
				'ldap',
				'cn=jdoe,ou=users,dc=example',
				1,
			]);

			expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
			expect(mockedDeps.updateOne).not.toHaveBeenCalled();
		});

		test('refuses a register without password before any read', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'register', linkUserId: null },
			)).rejects.toStrictEqual(new InvalidCredentialsError());

			expect(knexTracker.history.select).toStrictEqual([]);
			expect(mockedDeps.readPublicRegistrationOrRefuse).not.toHaveBeenCalled();
			expect(mockedDeps.createOne).not.toHaveBeenCalled();
		});

		test('passes its ALLOW_PUBLIC_REGISTRATION to the setting check', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
					allowPublicRegistration: false,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			mockedDeps.readPublicRegistrationOrRefuse.mockRejectedValueOnce(
				new ForbiddenError({ reason: 'Public registration is disabled' }),
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			)).rejects.toStrictEqual(
				new ForbiddenError({ reason: 'Public registration is disabled' }),
			);

			expect(mockedDeps.readPublicRegistrationOrRefuse.mock.calls).toStrictEqual([[
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } },
				false,
			]]);

			expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
			expect(emitter.emitFilter).not.toHaveBeenCalled();
			expect(mockedDeps.createOne).not.toHaveBeenCalled();
		});

		test('refuses to create a user while requireVerifiedEmail is on', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
				public_registration_role: 'role-public',
				public_registration_verify_email: false,
				public_registration_email_filter: null,
			});

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			)).rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.logger.warn).toHaveBeenCalledWith(
				'[LDAP] Unverified email can\'t create a user for provider "ldap"',
			);

			expect(emitter.emitFilter).not.toHaveBeenCalled();
			expect(mockedDeps.createOne).not.toHaveBeenCalled();
		});

		test('creates the user with defaultRoleId when no group matches', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					defaultRoleId: 'role-default',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
				public_registration_role: 'role-public',
				public_registration_verify_email: false,
				public_registration_email_filter: null,
			});

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-new',
			});

			mockedDeps.createOne.mockResolvedValueOnce('user-new');

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			)).resolves.toStrictEqual({ id: 'identity-1', user: 'user-new' });

			expect(vi.mocked(emitter.emitFilter).mock.calls[0]![1]).toStrictEqual({
				provider: 'ldap',
				first_name: undefined,
				last_name: undefined,
				email: undefined,
				external_identifier: 'cn=jdoe,ou=users,dc=example',
				role: 'role-default',
			});

			expect(mockedDeps.createOne.mock.calls).toStrictEqual([[{
				first_name: undefined,
				last_name: undefined,
				role: 'role-default',
				identities: [{
					kind: 'ldap',
					value: 'cn=jdoe,ou=users,dc=example',
					verified: true,
					primary: true,
					provider_email: null,
					auth_data: null,
					user_info: {
						dn: 'cn=jdoe,ou=users,dc=example',
						userAccountControl: 0,
					},
					scope: null,
				}],
			}]]);
		});

		test('falls back to the public registration role', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
				public_registration_role: 'role-public',
				public_registration_verify_email: false,
				public_registration_email_filter: null,
			});

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-new',
			});

			mockedDeps.createOne.mockResolvedValueOnce('user-new');

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			);

			expect(vi.mocked(emitter.emitFilter).mock.calls[0]![1]).toStrictEqual({
				provider: 'ldap',
				first_name: undefined,
				last_name: undefined,
				email: undefined,
				external_identifier: 'cn=jdoe,ou=users,dc=example',
				role: 'role-public',
			});
		});

		test('creates with what the auth.create hook returns', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
				public_registration_role: 'role-public',
				public_registration_verify_email: false,
				public_registration_email_filter: null,
			});

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-1',
				user: 'user-new',
			});

			mockedDeps.createOne.mockResolvedValueOnce('user-new');

			vi.mocked(emitter.emitFilter).mockResolvedValueOnce({
				external_identifier: 'cn=john,ou=users,dc=example',
				status: 'draft',
			});

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			);

			expect(mockedDeps.createOne.mock.calls).toStrictEqual([[{
				status: 'draft',
				identities: [{
					kind: 'ldap',
					value: 'cn=john,ou=users,dc=example',
					verified: true,
					primary: true,
					provider_email: null,
					auth_data: null,
					user_info: {
						dn: 'cn=jdoe,ou=users,dc=example',
						userAccountControl: 0,
					},
					scope: null,
				}],
			}]]);

			expect(knexTracker.history.select[0]!.bindings).toEqual([
				'ldap',
				'cn=john,ou=users,dc=example',
				1,
			]);
		});

		test('refuses an email held by another account', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: {
					objectName: 'cn=jdoe,ou=users,dc=example',
					attributes: [{ type: 'mail', values: ['john@example.com'] }],
				},
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
				public_registration_role: 'role-public',
				public_registration_verify_email: false,
				public_registration_email_filter: null,
			});

			knexTracker.on.select('directus_user_identities').response({
				id: 'identity-9',
				user: 'user-other',
			});

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			)).rejects.toStrictEqual(new InvalidProviderError());

			expect(mockedDeps.logger.warn).toHaveBeenCalledWith(
				'[LDAP] Failed to register user. Email held by another user'
				+ ' for provider "ldap"',
			);

			expect(knexTracker.history.select[0]!.bindings).toEqual([
				'email',
				'john@example.com',
				1,
			]);

			expect(mockedDeps.createOne).not.toHaveBeenCalled();
		});

		test('refuses a user that is not unique as an invalid provider', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
				public_registration_role: 'role-public',
				public_registration_verify_email: false,
				public_registration_email_filter: null,
			});

			const notUniqueError = new RecordNotUniqueError({
				collection: 'directus_user_identities',
				field: 'value',
				value: 'cn=jdoe,ou=users,dc=example',
			});

			mockedDeps.createOne.mockRejectedValueOnce(notUniqueError);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			)).rejects.toStrictEqual(new InvalidProviderError());

			expect(mockedDeps.logger.warn).toHaveBeenCalledWith(
				notUniqueError,
				'[LDAP] Failed to register user. User not unique',
			);
		});

		test('rethrows any other create failure', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: false,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			mockedDeps.readPublicRegistrationOrRefuse.mockResolvedValue({
				public_registration_role: 'role-public',
				public_registration_verify_email: false,
				public_registration_email_filter: null,
			});

			mockedDeps.createOne.mockRejectedValueOnce(
				new InvalidPayloadError({ reason: 'Bad email' }),
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			)).rejects.toStrictEqual(
				new InvalidPayloadError({ reason: 'Bad email' }),
			);
		});
	});

	describe('linking from a session', () => {
		test('binds as the user, then links the identity to the session', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: {
					objectName: 'cn=jdoe,ou=users,dc=example',
					attributes: [],
				},
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			knexTracker.on.select('directus_users')
				.responseOnce({ status: 'active' });

			knexTracker.on.select('directus_user_identities').responseOnce(undefined);
			mockedDeps.createIdentity.mockResolvedValueOnce('identity-2');

			knexTracker.on.select('directus_user_identities').responseOnce({
				id: 'identity-2',
				user: 'session-user',
				kind: 'ldap',
				value: 'cn=jdoe,ou=users,dc=example',
			});

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'link', linkUserId: 'session-user' },
			))
				.resolves.toStrictEqual({
					id: 'identity-2',
					user: 'session-user',
					kind: 'ldap',
					value: 'cn=jdoe,ou=users,dc=example',
				});

			expect(mockedDeps.ldapClient.bind).toHaveBeenCalledWith(
				'cn=jdoe,ou=users,dc=example',
				'pw',
				expect.any(Function),
			);

			expect(mockedDeps.createIdentity.mock.calls).toStrictEqual([[{
				user: 'session-user',
				kind: 'ldap',
				value: 'cn=jdoe,ou=users,dc=example',
				verified: true,
				primary: false,
				provider_email: null,
				auth_data: null,
				user_info: {
					dn: 'cn=jdoe,ou=users,dc=example',
					userAccountControl: 0,
				},
				scope: null,
			}]]);

			expect(mockedDeps.createOne).not.toHaveBeenCalled();
			expect(mockedDeps.readPublicRegistrationOrRefuse).not.toHaveBeenCalled();
		});

		test('refuses a bind past the login attempts (point 1 A)', async () => {
			// The limiter reads `new Date()` as well as `Date.now()`
			vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

			onTestFinished(() => {
				vi.useRealTimers();
			});

			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			mockedDeps.readSettings.mockResolvedValue({ auth_login_attempts: 1 });

			for (let attempt = 0; attempt < 2; attempt++) {
				replySearch(['searchEntry']);

				replySearch(['searchEntry', {
					pojo: { objectName: 'cn=ada,ou=users,dc=example', attributes: [] },
				}]);
			}

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(new ldap.InvalidCredentialsError());
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'ada', password: 'guess-1' },
				{ purpose: 'link', linkUserId: 'bob' },
			)).rejects.toStrictEqual(new InvalidCredentialsError());

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'ada', password: 'guess-2' },
				{ purpose: 'link', linkUserId: 'bob' },
			)).rejects.toStrictEqual(new HitRateLimitError({
				limit: 1,
				reset: new Date(1_764_460_801_000),
			}));

			expect(mockedDeps.ldapClient.bind.mock.calls.length).toBe(1);
		});

		test('refuses a link without password before any read', async () => {
			const ldapProtocol = new LDAPAuthProtocol(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: {
					objectName: 'cn=jdoe,ou=users,dc=example',
					attributes: [],
				},
			}]);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'link', linkUserId: 'session-user' },
			))
				.rejects.toStrictEqual(new InvalidCredentialsError());

			expect(knexTracker.history.select).toStrictEqual([]);
			expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
		});
	});
});

describe('LDAPAuthProtocol.verify', () => {
	test('refuses a user without identity', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		await expect(ldapProtocol.verify({ identity: null } as any, 'pw'))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
	});

	test('refuses an identity of another provider', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		await expect(ldapProtocol.verify({
			identity: { kind: 'email', value: 'jdoe@example.com' },
		} as any, 'pw')).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
	});

	test('refuses a missing password', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		await expect(ldapProtocol.verify(
			{ identity: { kind: 'ldap', value: 'cn=jdoe' } } as any,
		))
			.rejects.toStrictEqual(new InvalidCredentialsError());
	});

	// Many LDAP servers accept an empty password as an anonymous bind.
	test('refuses an empty password without binding', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		mockedDeps.ldapClient.bind.mockImplementationOnce(
			(_bindDn: string, _bindPassword: string, bindCallback: any) => {
				bindCallback(null);
			},
		);

		await expect(ldapProtocol.verify(
			{ identity: { kind: 'ldap', value: 'cn=jdoe' } } as any,
			'',
		))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
	});

	test('binds a fresh non-reconnecting client as the user', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
				client: { timeout: 5, reconnect: true },
			},
		);

		mockedDeps.ldapClient.bind.mockImplementationOnce(
			(_bindDn: string, _bindPassword: string, bindCallback: any) => {
				bindCallback(null);
			},
		);

		await expect(ldapProtocol.verify(
			{ identity: { kind: 'ldap', value: 'cn=jdoe' } } as any,
			'pw',
		))
			.resolves.toBeUndefined();

		expect(ldap.createClient).toHaveBeenLastCalledWith({
			url: 'ldap://ldap.example',
			timeout: 5,
			reconnect: false,
		});

		expect(mockedDeps.ldapClient.bind).toHaveBeenCalledWith(
			'cn=jdoe',
			'pw',
			expect.any(Function),
		);

		expect(mockedDeps.ldapClient.destroy).toHaveBeenCalledOnce();
	});

	test('ignores a client config that is not an object', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
				client: 'not-an-object',
			},
		);

		mockedDeps.ldapClient.bind.mockImplementationOnce(
			(_bindDn: string, _bindPassword: string, bindCallback: any) => {
				bindCallback(null);
			},
		);

		await ldapProtocol.verify(
			{ identity: { kind: 'ldap', value: 'cn=jdoe' } } as any,
			'pw',
		);

		expect(ldap.createClient).toHaveBeenLastCalledWith({
			url: 'ldap://ldap.example',
			reconnect: false,
		});
	});

	test('refuses a wrong password and still destroys the client', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		mockedDeps.ldapClient.bind.mockImplementationOnce(
			(_bindDn: string, _bindPassword: string, bindCallback: any) =>
				bindCallback(new ldap.InvalidCredentialsError('bad password')),
		);

		await expect(ldapProtocol.verify(
			{ identity: { kind: 'ldap', value: 'cn=jdoe' } } as any,
			'pw',
		))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.destroy).toHaveBeenCalledOnce();
	});

	test('refuses when the user client errors', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		mockedDeps.ldapClient.on.mockImplementationOnce(
			(_eventName: string, errorListener: any) => {
				errorListener(new Error('ECONNREFUSED'));
			},
		);

		await expect(ldapProtocol.verify(
			{ identity: { kind: 'ldap', value: 'cn=jdoe' } } as any,
			'pw',
		))
			.rejects.toStrictEqual(new ServiceUnavailableError({
				service: 'ldap',
				reason: 'Service returned unexpected error: ECONNREFUSED',
			}));
	});

	test('login verifies the payload password', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		mockedDeps.ldapClient.bind.mockImplementationOnce(
			(_bindDn: string, _bindPassword: string, bindCallback: any) => {
				bindCallback(null);
			},
		);

		await ldapProtocol.login(
			{ identity: { kind: 'ldap', value: 'cn=jdoe' } } as any,
			{ password: 'pw' },
		);

		expect(mockedDeps.ldapClient.bind).toHaveBeenCalledWith(
			'cn=jdoe',
			'pw',
			expect.any(Function),
		);
	});
});

describe('LDAPAuthProtocol.refresh', () => {
	test('refuses a user without identity', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		replySearch(['searchEntry']);

		await expect(ldapProtocol.refresh({ identity: null } as any))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.search).toHaveBeenCalledOnce();
	});

	test('refuses a disabled account', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		replySearch(['searchEntry']);

		replySearch(['searchEntry', {
			pojo: {
				objectName: 'cn=jdoe,ou=users,dc=example',
				attributes: [{ type: 'userAccountControl', values: ['514'] }],
			},
		}]);

		await expect(ldapProtocol.refresh({
			identity: { kind: 'ldap', value: 'cn=jdoe,ou=users,dc=example' },
		} as any)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.search).toHaveBeenLastCalledWith(
			'cn=jdoe,ou=users,dc=example',
			{
				filter: undefined,
				scope: undefined,
				attributes: ['uid', 'givenName', 'sn', 'mail', 'userAccountControl'],
			},
			expect.any(Function),
		);
	});

	test('accepts a normal account', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		replySearch(['searchEntry']);

		replySearch(['searchEntry', {
			pojo: {
				objectName: 'cn=jdoe,ou=users,dc=example',
				attributes: [{ type: 'userAccountControl', values: ['512'] }],
			},
		}]);

		await expect(ldapProtocol.refresh({
			identity: { kind: 'ldap', value: 'cn=jdoe,ou=users,dc=example' },
		} as any)).resolves.toBeUndefined();
	});

	test('accepts a user LDAP no longer returns', async () => {
		const ldapProtocol = new LDAPAuthProtocol(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		replySearch(['searchEntry']);
		replySearch(['end']);

		await expect(ldapProtocol.refresh({
			identity: { kind: 'ldap', value: 'cn=jdoe,ou=users,dc=example' },
		} as any)).resolves.toBeUndefined();
	});
});

describe('createLDAPAuthRouter', () => {
	test('refuses a body without password', async () => {
		const ldapRouter = createLDAPAuthRouter('ldap');
		const nextHandler = vi.fn();

		await ldapRouter.stack[0]!.route!.stack[0]!.handle(
			{
				ip: '10.0.0.1',
				get: () => undefined,
				body: { identifier: 'jdoe' },
				schema: {},
			} as any,
			{ locals: {} } as any,
			nextHandler,
		);

		expect(nextHandler).toHaveBeenCalledWith(new InvalidPayloadError({
			reason: '"password" is required',
		}));

		expect(mockedDeps.login).not.toHaveBeenCalled();
	});

	test('answers both tokens in json mode by default', async () => {
		const ldapRouter = createLDAPAuthRouter('ldap');
		const nextHandler = vi.fn();
		const httpResponse = { locals: {} as Record<string, unknown>, cookie: vi.fn() };

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[0]!.handle(
			{
				ip: '10.0.0.1',
				get: (headerName: string) => {
					const requestHeaders: Record<string, string> = {
						'user-agent': 'curl/8.0',
						'origin': 'https://app.example',
					};

					return requestHeaders[headerName];
				},
				body: { identifier: 'jdoe', password: 'pw', otp: '123456' },
				schema: { collections: {} },
			} as any,
			httpResponse as any,
			nextHandler,
		);

		expect(mockedDeps.login).toHaveBeenCalledWith(
			'ldap',
			{ identifier: 'jdoe', password: 'pw', otp: '123456' },
			{ session: false, otp: '123456', purpose: 'login' },
		);

		expect(httpResponse.locals).toEqual({
			payload: {
				data: {
					access_token: 'access-1',
					expires: 900000,
					refresh_token: 'refresh-1',
				},
			},
		});

		expect(httpResponse.cookie).not.toHaveBeenCalled();
		expect(nextHandler).toHaveBeenCalledWith();
	});

	test('passes the client ip, user agent and origin as accountability', async () => {
		const { AuthenticationService } = await import(
			'../../services/authentication.js'
		);

		const ldapRouter = createLDAPAuthRouter('ldap');

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[0]!.handle(
			{
				ip: '10.0.0.1',
				get: (headerName: string) => {
					const requestHeaders: Record<string, string> = {
						'user-agent': 'curl/8.0',
						'origin': 'https://app.example',
					};

					return requestHeaders[headerName];
				},
				body: { identifier: 'jdoe', password: 'pw' },
				schema: { collections: {} },
			} as any,
			{ locals: {}, cookie: vi.fn() } as any,
			vi.fn(),
		);

		expect(AuthenticationService).toHaveBeenCalledWith({
			accountability: {
				role: null,
				user: null,
				roles: [],
				admin: false,
				app: false,
				ip: '10.0.0.1',
				userAgent: 'curl/8.0',
				origin: 'https://app.example',
			},
			schema: { collections: {} },
		});
	});

	test('sets the refresh cookie in cookie mode', async () => {
		const ldapRouter = createLDAPAuthRouter('ldap');
		const nextHandler = vi.fn();
		const httpResponse = { locals: {} as Record<string, unknown>, cookie: vi.fn() };

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[0]!.handle(
			{
				ip: '10.0.0.1',
				get: () => undefined,
				body: { identifier: 'jdoe', password: 'pw', mode: 'cookie' },
				schema: {},
			} as any,
			httpResponse as any,
			nextHandler,
		);

		expect(httpResponse.cookie).toHaveBeenCalledWith(
			'directus_refresh_token',
			'refresh-1',
			REFRESH_COOKIE_OPTIONS,
		);

		expect(httpResponse.locals).toEqual({
			payload: { data: { access_token: 'access-1', expires: 900000 } },
		});
	});

	test('sets the session cookie in session mode', async () => {
		const ldapRouter = createLDAPAuthRouter('ldap');
		const nextHandler = vi.fn();
		const httpResponse = { locals: {} as Record<string, unknown>, cookie: vi.fn() };

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[0]!.handle(
			{
				ip: '10.0.0.1',
				get: () => undefined,
				body: { identifier: 'jdoe', password: 'pw', mode: 'session' },
				schema: {},
			} as any,
			httpResponse as any,
			nextHandler,
		);

		expect(mockedDeps.login).toHaveBeenCalledWith(
			'ldap',
			{ identifier: 'jdoe', password: 'pw', mode: 'session' },
			{ session: true, otp: undefined, purpose: 'login' },
		);

		expect(httpResponse.cookie).toHaveBeenCalledWith(
			'directus_session_token',
			'access-1',
			SESSION_COOKIE_OPTIONS,
		);

		expect(httpResponse.locals).toEqual({
			payload: { data: { access_token: 'access-1', expires: 900000 } },
		});
	});

	test('a link router adds the identity and opens no session', async () => {
		const ldapRouter = createLDAPAuthRouter('ldap', 'link');
		const nextHandler = vi.fn();
		const httpResponse = { locals: {} as Record<string, unknown>, cookie: vi.fn() };
		const getIdentity = vi.fn().mockResolvedValueOnce({ id: 'identity-2' });

		vi.mocked(getAuthProvider).mockReturnValueOnce({ getIdentity } as any);

		await ldapRouter.stack[0]!.route!.stack[0]!.handle(
			{
				ip: '10.0.0.1',
				get: () => undefined,
				body: { identifier: 'jdoe', password: 'pw' },
				schema: {},
				accountability: { user: 'session-user' },
				cookies: { directus_session_token: 'session-token' },
				token: 'session-token',
			} as any,
			httpResponse as any,
			nextHandler,
		);

		expect(getAuthProvider).toHaveBeenCalledWith('ldap');

		expect(getIdentity).toHaveBeenCalledWith(
			{ identifier: 'jdoe', password: 'pw' },
			{ purpose: 'link', linkUserId: 'session-user' },
		);

		expect(httpResponse.locals).toEqual({
			payload: { data: { id: 'identity-2' } },
		});

		expect(mockedDeps.login).not.toHaveBeenCalled();
		expect(httpResponse.cookie).not.toHaveBeenCalled();
		expect(nextHandler).toHaveBeenCalledWith();
	});

	test('a register router logs in with the register purpose', async () => {
		const ldapRouter = createLDAPAuthRouter('ldap', 'register');
		const nextHandler = vi.fn();
		const httpResponse = { locals: {} as Record<string, unknown>, cookie: vi.fn() };

		mockedDeps.login.mockResolvedValueOnce({
			accessToken: 'access-1',
			refreshToken: 'refresh-1',
			expires: 900000,
		});

		await ldapRouter.stack[0]!.route!.stack[0]!.handle(
			{
				ip: '10.0.0.1',
				get: () => undefined,
				body: { identifier: 'jdoe', password: 'pw' },
				schema: {},
			} as any,
			httpResponse as any,
			nextHandler,
		);

		expect(mockedDeps.login).toHaveBeenCalledWith(
			'ldap',
			{ identifier: 'jdoe', password: 'pw' },
			{ session: false, otp: undefined, purpose: 'register' },
		);

		expect(httpResponse.locals).toEqual({
			payload: {
				data: {
					access_token: 'access-1',
					expires: 900000,
					refresh_token: 'refresh-1',
				},
			},
		});
	});
});
