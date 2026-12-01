import {
	ForbiddenError,
	HitRateLimitError,
	InvalidCredentialsError,
	InvalidAuthProviderConfigError,
	InvalidProviderError,
	ServiceUnavailableError,
	UnexpectedResponseError,
	UserSuspendedError,
} from '@directus/errors';
import ldap from 'ldapjs';
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	onTestFinished,
	test,
	vi,
} from 'vitest';
import { createLdapProtocol } from './ldap-protocol.js';
import {
	FakeRateLimiterRes,
	fakeContext,
	mockedDeps,
	replySearch,
} from './test-context.js';

vi.mock('ldapjs', async (importOriginal) => {
	const actualLdap = await importOriginal<{ default: object }>();
	const testContext = await import('./test-context.js');

	return {
		default: {
			...actualLdap.default,
			createClient: vi.fn(() => testContext.mockedDeps.ldapClient),
		},
	};
});

beforeEach(() => {
	mockedDeps.readSettings.mockResolvedValue({ auth_login_attempts: null });
	vi.mocked(fakeContext.auth.isEmailUnverified).mockReturnValue(false);
});

afterEach(() => {
	vi.resetAllMocks();
	mockedDeps.bindLimiter.points = 0;
});

describe('createLdapProtocol', () => {
	test('creates one bind limiter per protocol', () => {
		createLdapProtocol(fakeContext);

		expect(fakeContext.auth.createRateLimiter).toHaveBeenCalledExactlyOnceWith(
			'RATE_LIMITER',
			{ keyPrefix: 'ldap-bind' },
		);
	});
});

describe('LDAPAuthProtocol constructor', () => {
	test('refuses a config without bindDn', () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		expect(() => {
			return new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
				{
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);
		}).toThrow(new InvalidAuthProviderConfigError({ provider: 'ldap' }));

		expect(mockedDeps.logger.error).toHaveBeenCalledExactlyOnceWith(
			'[ldap:ldap] Invalid provider config',
		);
	});

	test('refuses a config without bindPassword', () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		expect(() => {
			return new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		expect(() => {
			return new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		expect(() => {
			return new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					clientUrl: 'ldap://ldap.example',
				},
			);
		}).toThrow(
			new InvalidAuthProviderConfigError({ provider: undefined as any }),
		);
	});

	test('refuses a config with neither clientUrl nor socketPath', () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		expect(() => {
			return new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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

		expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
			'connection reset',
			'[ldap:ldap] Client error',
		);
	});
});

describe('LDAPAuthProtocol.getIdentity', () => {
	test('refuses a payload without identifier', async () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.search).not.toHaveBeenCalled();
	});

	describe('bind user healthcheck', () => {
		test('reports a rejected bind user search as invalid credentials', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.ldapClient.search).toHaveBeenCalledWith(
				'cn=admin',
				{},
				expect.any(Function),
			);
		});

		test('reports any other search failure as ldap unavailable', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new ServiceUnavailableError({
				service: 'ldap',
				reason: 'Service returned unexpected error: server busy',
			}));
		});

		test('maps inappropriate authentication to invalid credentials', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new InvalidCredentialsError());
		});

		test('maps insufficient access rights to invalid credentials', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new InvalidCredentialsError());
		});

		test('refuses when the bind user cannot read its own record', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new UnexpectedResponseError());

			expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
				'[ldap:ldap] Failed to find bind user record',
			);
		});

		test('refuses when the bind search ends without a result', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new UnexpectedResponseError());
		});

		test('lets a successful bind search end before its entry', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.ldapClient.search).toHaveBeenCalledTimes(2);
			expect(mockedDeps.logger.warn).not.toHaveBeenCalled();
		});

		test('rebinds after a search error, then looks the user up', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.ldapClient.bind).toHaveBeenCalledWith(
				'cn=admin',
				'secret',
				expect.any(Function),
			);

			expect(mockedDeps.ldapClient.search).toHaveBeenCalledTimes(2);
		});

		test('reports a rebind with bad credentials as an invalid config', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(new ldap.InvalidCredentialsError('bad bind'));
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			)).rejects.toStrictEqual(
				new InvalidAuthProviderConfigError({ provider: 'ldap' }),
			);

			expect(mockedDeps.logger.warn).toHaveBeenCalledExactlyOnceWith(
				'[ldap:ldap] Invalid bind user',
			);
		});

		test('reports any other rebind failure as ldap unavailable', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
					bindCallback(new ldap.UnavailableError('down'));
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			)).rejects.toStrictEqual(new ServiceUnavailableError({
				service: 'ldap',
				reason: 'Service returned unexpected error: down',
			}));
		});
	});

	describe('user lookup', () => {
		test('searches one level under userDn by cn by default', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.ldapClient.search).toHaveBeenLastCalledWith(
				'ou=users,dc=example',
				{
					filter: expect.objectContaining({
						attribute: 'cn',
						value: 'jdoe',
					}),
					scope: 'one',
					attributes: [
						'uid',
						'givenName',
						'sn',
						'mail',
						'userAccountControl',
					],
				},
				expect.any(Function),
			);
		});

		test('searches with the configured attributes and scope', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new InvalidCredentialsError());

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
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new ServiceUnavailableError({
				service: 'ldap',
				reason: 'Service returned unexpected error: server busy',
			}));
		});

		test('refuses when the user search errors midway', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new ServiceUnavailableError({
				service: 'ldap',
				reason: 'Service returned unexpected error: size limit',
			}));
		});
	});

	describe('login', () => {
		test('resolves the identity of the DN with nothing to sync', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: 'knex-handle', schema: { collections: {} } } as any,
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

			vi.mocked(fakeContext.auth.resolveSsoIdentity).mockResolvedValueOnce({
				id: 'identity-1',
				user: 'user-1',
			} as any);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			)).resolves.toStrictEqual({ id: 'identity-1', user: 'user-1' });

			expect(fakeContext.auth.isEmailUnverified).toHaveBeenCalledWith(
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
				undefined,
			);

			expect(vi.mocked(fakeContext.auth.resolveSsoIdentity).mock.calls)
				.toStrictEqual([[
					{ knex: 'knex-handle', schema: { collections: {} } },
					{
						logPrefix: '[ldap:ldap]',
						provider: 'ldap',
						identifier: 'cn=jdoe,ou=users,dc=example',
						email: undefined,
						emailUnverified: false,
						userInfo: {
							dn: 'cn=jdoe,ou=users,dc=example',
							userAccountControl: 0,
						},
						scope: null,
						updatePayload: {},
						createPayload: {
							provider: 'ldap',
							first_name: undefined,
							last_name: undefined,
							email: undefined,
							external_identifier: 'cn=jdoe,ou=users,dc=example',
							role: undefined,
						},
						hookMeta: {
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
						allowPublicRegistration: undefined,
					},
					{ purpose: 'login', linkUserId: null },
				]]);

			expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();

			expect(fakeContext.auth.readPublicRegistrationOrRefuse)
				.not
				.toHaveBeenCalled();
		});

		test('passes the DN as LDAP spells it', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(
				vi.mocked(fakeContext.auth.resolveSsoIdentity).mock.calls[0]![1]
					.identifier,
			).toBe('CN=JDoe,OU=Users,DC=Example');
		});

		test('passes the unverified email flag of the provider', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
					requireVerifiedEmail: true,
				},
			);

			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=jdoe,ou=users,dc=example', attributes: [] },
			}]);

			vi.mocked(fakeContext.auth.isEmailUnverified).mockReturnValueOnce(true);

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(
				vi.mocked(fakeContext.auth.resolveSsoIdentity).mock.calls[0]![1]
					.emailUnverified,
			).toBe(true);
		});

		test('rethrows what the identity resolution refuses', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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

			vi.mocked(fakeContext.auth.resolveSsoIdentity).mockRejectedValueOnce(
				new InvalidProviderError(),
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			)).rejects.toStrictEqual(new InvalidProviderError());
		});

		test('syncs the user info read from LDAP when syncUserInfo is on', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(vi.mocked(fakeContext.auth.resolveSsoIdentity).mock.calls[0]![1])
				.toStrictEqual({
					logPrefix: '[ldap:ldap]',
					provider: 'ldap',
					identifier: 'cn=jdoe,ou=users,dc=example',
					email: 'john@example.com',
					emailUnverified: false,
					userInfo: {
						dn: 'cn=jdoe,ou=users,dc=example',
						userAccountControl: 512,
						firstName: 'John',
						lastName: 'Doe',
						email: 'john@example.com',
						uid: 'jdoe',
					},
					scope: null,
					updatePayload: {
						first_name: 'John',
						last_name: 'Doe',
						email: 'john@example.com',
					},
					createPayload: {
						provider: 'ldap',
						first_name: 'John',
						last_name: 'Doe',
						email: 'john@example.com',
						external_identifier: 'cn=jdoe,ou=users,dc=example',
						role: undefined,
					},
					hookMeta: {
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
					},
					allowPublicRegistration: undefined,
				});
		});

		test('syncs the role of the first matching LDAP group', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const roleQuery = {
				select: vi.fn(),
				from: vi.fn(),
				whereRaw: vi.fn(),
				first: vi.fn(),
			};

			roleQuery.select.mockReturnValue(roleQuery);
			roleQuery.from.mockReturnValue(roleQuery);
			roleQuery.whereRaw.mockReturnValue(roleQuery);
			roleQuery.first.mockResolvedValue({ id: 'role-editor' });

			const ldapProtocol = new LdapProtocol(
				{ knex: roleQuery, schema: { collections: {}, relations: [] } } as any,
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

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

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

			expect(roleQuery.select).toHaveBeenCalledWith('id');
			expect(roleQuery.from).toHaveBeenCalledWith('directus_roles');

			expect(roleQuery.whereRaw).toHaveBeenCalledWith(
				'LOWER(??) IN (?,?,?)',
				['name', 'editors', 'ops', 'admins'],
			);

			const ssoProfile = vi.mocked(fakeContext.auth.resolveSsoIdentity)
				.mock
				.calls[0]![1];

			expect(ssoProfile.updatePayload).toStrictEqual({ role: 'role-editor' });
			expect(ssoProfile.createPayload['role']).toBe('role-editor');

			expect(ssoProfile.hookMeta['providerPayload']).toStrictEqual({
				userInfo: {
					dn: 'cn=jdoe,ou=users,dc=example',
					userAccountControl: 0,
				},
				userRole: { id: 'role-editor' },
			});
		});

		test('matches groups by uid when groupAttribute is memberUid', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);
			const roleQuery = { select: vi.fn() };

			const ldapProtocol = new LdapProtocol(
				{ knex: roleQuery, schema: { collections: {}, relations: [] } } as any,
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

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(roleQuery.select).not.toHaveBeenCalled();

			const ssoProfile = vi.mocked(fakeContext.auth.resolveSsoIdentity)
				.mock
				.calls[0]![1];

			expect(ssoProfile.updatePayload).toStrictEqual({ role: 'role-default' });
			expect(ssoProfile.createPayload['role']).toBe('role-default');
		});

		test('clears the role when no group matches and no default exists', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'login', linkUserId: null },
			);

			expect(
				vi.mocked(fakeContext.auth.resolveSsoIdentity).mock.calls[0]![1]
					.updatePayload,
			).toStrictEqual({ role: null });
		});

		test('refuses when the group search is rejected', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new ServiceUnavailableError({
				service: 'ldap',
				reason: 'Service returned unexpected error: server busy',
			}));

			expect(fakeContext.auth.resolveSsoIdentity).not.toHaveBeenCalled();
		});

		test('refuses when the group search errors midway', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			)).rejects.toStrictEqual(new ServiceUnavailableError({
				service: 'ldap',
				reason: 'Service returned unexpected error: size limit',
			}));
		});
	});

	describe('registering', () => {
		test('binds as the user, then resolves a register', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const roleQuery = {
				select: vi.fn(),
				from: vi.fn(),
				whereRaw: vi.fn(),
				first: vi.fn(),
			};

			roleQuery.select.mockReturnValue(roleQuery);
			roleQuery.from.mockReturnValue(roleQuery);
			roleQuery.whereRaw.mockReturnValue(roleQuery);
			roleQuery.first.mockResolvedValue({ id: 'role-editor' });

			const ldapProtocol = new LdapProtocol(
				{ knex: roleQuery, schema: { collections: {} } } as any,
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

			vi.mocked(fakeContext.auth.resolveSsoIdentity).mockResolvedValueOnce({
				id: 'identity-1',
				user: 'user-new',
			} as any);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			)).resolves.toStrictEqual({ id: 'identity-1', user: 'user-new' });

			expect(mockedDeps.ldapClient.bind).toHaveBeenCalledWith(
				'cn=jdoe,ou=users,dc=example',
				'pw',
				expect.any(Function),
			);

			expect(mockedDeps.ldapClient.destroy).toHaveBeenCalledOnce();

			expect(
				vi.mocked(fakeContext.auth.readPublicRegistrationOrRefuse).mock.calls,
			).toStrictEqual([[
				{ knex: roleQuery, schema: { collections: {} } },
				undefined,
			]]);

			expect(vi.mocked(fakeContext.auth.resolveSsoIdentity).mock.calls)
				.toStrictEqual([[
					{ knex: roleQuery, schema: { collections: {} } },
					{
						logPrefix: '[ldap:ldap]',
						provider: 'ldap',
						identifier: 'cn=jdoe,ou=users,dc=example',
						email: 'john@example.com',
						emailUnverified: false,
						userInfo: {
							dn: 'cn=jdoe,ou=users,dc=example',
							userAccountControl: 0,
							firstName: 'John',
							lastName: 'Doe',
							email: 'john@example.com',
						},
						scope: null,
						updatePayload: { role: 'role-editor' },
						createPayload: {
							provider: 'ldap',
							first_name: 'John',
							last_name: 'Doe',
							email: 'john@example.com',
							external_identifier: 'cn=jdoe,ou=users,dc=example',
							role: 'role-editor',
						},
						hookMeta: {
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
						allowPublicRegistration: undefined,
					},
					{ purpose: 'register', linkUserId: null },
				]]);
		});

		test('refuses a register without password before any read', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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

			expect(fakeContext.auth.readPublicRegistrationOrRefuse)
				.not
				.toHaveBeenCalled();

			expect(mockedDeps.readSettings).not.toHaveBeenCalled();
			expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
			expect(fakeContext.auth.resolveSsoIdentity).not.toHaveBeenCalled();
		});

		test('passes its ALLOW_PUBLIC_REGISTRATION to the setting check', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {} } } as any,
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

			vi.mocked(fakeContext.auth.readPublicRegistrationOrRefuse)
				.mockRejectedValueOnce(
					new ForbiddenError({ reason: 'Public registration is disabled' }),
				);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			)).rejects.toStrictEqual(
				new ForbiddenError({ reason: 'Public registration is disabled' }),
			);

			expect(
				vi.mocked(fakeContext.auth.readPublicRegistrationOrRefuse).mock.calls,
			).toStrictEqual([[{ knex: {}, schema: { collections: {} } }, false]]);

			expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
			expect(fakeContext.auth.resolveSsoIdentity).not.toHaveBeenCalled();
		});

		test('creates the user with defaultRoleId when no group matches', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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

			await ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'register', linkUserId: null },
			);

			const ssoProfile = vi.mocked(fakeContext.auth.resolveSsoIdentity)
				.mock
				.calls[0]![1];

			expect(ssoProfile.updatePayload).toStrictEqual({});

			expect(ssoProfile.createPayload).toStrictEqual({
				provider: 'ldap',
				first_name: undefined,
				last_name: undefined,
				email: undefined,
				external_identifier: 'cn=jdoe,ou=users,dc=example',
				role: 'role-default',
			});
		});
	});

	describe('linking from a session', () => {
		test('binds as the user, then resolves a link', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {} } } as any,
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

			vi.mocked(fakeContext.auth.resolveSsoIdentity).mockResolvedValueOnce({
				id: 'identity-2',
				user: 'session-user',
			} as any);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'link', linkUserId: 'session-user' },
			)).resolves.toStrictEqual({ id: 'identity-2', user: 'session-user' });

			expect(mockedDeps.readSettings).toHaveBeenCalledWith({
				fields: ['auth_login_attempts'],
			});

			expect(fakeContext.services.SettingsService).toHaveBeenCalledWith({
				knex: {},
				schema: { collections: {} },
			});

			expect(mockedDeps.ldapClient.bind).toHaveBeenCalledWith(
				'cn=jdoe,ou=users,dc=example',
				'pw',
				expect.any(Function),
			);

			expect(mockedDeps.bindLimiter.consume).not.toHaveBeenCalled();

			expect(
				vi.mocked(fakeContext.auth.resolveSsoIdentity).mock.calls[0]![2],
			).toStrictEqual({ purpose: 'link', linkUserId: 'session-user' });

			expect(fakeContext.auth.readPublicRegistrationOrRefuse)
				.not
				.toHaveBeenCalled();
		});

		// Point 38 A: the kit's link reads the session account's status
		test('refuses a link to a session account that is not active', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {} } } as any,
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

			vi.mocked(fakeContext.auth.resolveSsoIdentity).mockRejectedValueOnce(
				new UserSuspendedError(),
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe', password: 'pw' },
				{ purpose: 'link', linkUserId: 'session-user' },
			)).rejects.toStrictEqual(new UserSuspendedError());

			expect(mockedDeps.ldapClient.bind).toHaveBeenCalledWith(
				'cn=jdoe,ou=users,dc=example',
				'pw',
				expect.any(Function),
			);
		});

		test('spends and then clears a bind attempt (point 1 A)', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {} } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			mockedDeps.readSettings.mockResolvedValue({ auth_login_attempts: 3 });
			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=ada,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(null);
				},
			);

			await ldapProtocol.getIdentity(
				{ identifier: 'ada', password: 'pw' },
				{ purpose: 'link', linkUserId: 'bob' },
			);

			expect(mockedDeps.bindLimiter.points).toBe(3);

			expect(mockedDeps.bindLimiter.consume).toHaveBeenCalledExactlyOnceWith(
				'ldap:cn=ada,ou=users,dc=example',
			);

			expect(mockedDeps.bindLimiter.delete).toHaveBeenCalledExactlyOnceWith(
				'ldap:cn=ada,ou=users,dc=example',
			);
		});

		test('refuses a bind past the login attempts (point 1 A)', async () => {
			vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

			onTestFinished(() => {
				vi.useRealTimers();
			});

			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {} } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			mockedDeps.readSettings.mockResolvedValue({ auth_login_attempts: 1 });
			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=ada,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.bindLimiter.consume.mockRejectedValueOnce(
				new FakeRateLimiterRes(1000),
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'ada', password: 'guess-2' },
				{ purpose: 'link', linkUserId: 'bob' },
			)).rejects.toStrictEqual(new HitRateLimitError({
				limit: 1,
				reset: new Date(1_764_460_801_000),
			}));

			expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
			expect(mockedDeps.bindLimiter.delete).not.toHaveBeenCalled();
		});

		test('keeps the attempt a refused bind spent', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {} } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			mockedDeps.readSettings.mockResolvedValue({ auth_login_attempts: 1 });
			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=ada,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.ldapClient.bind.mockImplementationOnce(
				(_bindDn: string, _bindPassword: string, bindCallback: any) => {
					bindCallback(new ldap.InvalidCredentialsError());
				},
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'ada', password: 'guess-1' },
				{ purpose: 'link', linkUserId: 'bob' },
			)).rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.bindLimiter.consume).toHaveBeenCalledOnce();
			expect(mockedDeps.bindLimiter.delete).not.toHaveBeenCalled();
		});

		test('rethrows a limiter failure that is no rate limit', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {} } } as any,
				{
					bindDn: 'cn=admin',
					bindPassword: 'secret',
					userDn: 'ou=users,dc=example',
					provider: 'ldap',
					clientUrl: 'ldap://ldap.example',
				},
			);

			mockedDeps.readSettings.mockResolvedValue({ auth_login_attempts: 1 });
			replySearch(['searchEntry']);

			replySearch(['searchEntry', {
				pojo: { objectName: 'cn=ada,ou=users,dc=example', attributes: [] },
			}]);

			mockedDeps.bindLimiter.consume.mockRejectedValueOnce(
				new Error('redis down'),
			);

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'ada', password: 'pw' },
				{ purpose: 'link', linkUserId: 'bob' },
			)).rejects.toStrictEqual(new Error('redis down'));

			expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
		});

		test('refuses a link without password before any read', async () => {
			const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

			const ldapProtocol = new LdapProtocol(
				{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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

			await expect(ldapProtocol.getIdentity(
				{ identifier: 'jdoe' },
				{ purpose: 'link', linkUserId: 'session-user' },
			)).rejects.toStrictEqual(new InvalidCredentialsError());

			expect(mockedDeps.readSettings).not.toHaveBeenCalled();
			expect(fakeContext.auth.resolveSsoIdentity).not.toHaveBeenCalled();
		});
	});
});

describe('LDAPAuthProtocol.verify', () => {
	test('refuses a user without identity', async () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
			{
				bindDn: 'cn=admin',
				bindPassword: 'secret',
				userDn: 'ou=users,dc=example',
				provider: 'ldap',
				clientUrl: 'ldap://ldap.example',
			},
		);

		await expect(ldapProtocol.verify({ identity: null } as any, 'pw'))
			.rejects
			.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
	});

	test('refuses an identity of another provider', async () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		)).rejects.toStrictEqual(new InvalidCredentialsError());
	});

	// Many LDAP servers accept an empty password as an anonymous bind.
	test('refuses an empty password without binding', async () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.bind).not.toHaveBeenCalled();
	});

	test('binds a fresh non-reconnecting client as the user', async () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		)).resolves.toBeUndefined();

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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
				bindCallback(new ldap.InvalidCredentialsError('bad password'));
			},
		);

		await expect(ldapProtocol.verify(
			{ identity: { kind: 'ldap', value: 'cn=jdoe' } } as any,
			'pw',
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.destroy).toHaveBeenCalledOnce();
	});

	test('refuses when the user client errors', async () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		)).rejects.toStrictEqual(new ServiceUnavailableError({
			service: 'ldap',
			reason: 'Service returned unexpected error: ECONNREFUSED',
		}));
	});

	test('login verifies the payload password', async () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
			.rejects
			.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.ldapClient.search).toHaveBeenCalledOnce();
	});

	test('refuses a disabled account', async () => {
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
		const { protocolClass: LdapProtocol } = createLdapProtocol(fakeContext);

		const ldapProtocol = new LdapProtocol(
			{ knex: {}, schema: { collections: {}, relations: [] } } as any,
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
