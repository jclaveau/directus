import {
	ForbiddenError,
	InvalidCredentialsError,
	InvalidPayloadError,
	InvalidProviderError,
	ReauthenticationRequiredError,
	RecordNotUniqueError,
	UserSuspendedError,
} from '@directus/errors';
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
import { recordAuthEvents } from '../../services/auth-events.js';
import {
	activateRegisteredUser,
	readPublicRegistrationOrRefuse,
	removeSquattedAccess,
	UsersService,
} from '../../services/users.js';
import { transaction } from '../../utils/transaction.js';
import {
	recordClaimAndCreateHeldAddressError,
	createHeldAddressError,
	flagRenamedAddressContact,
	mailLinkedIdentity,
	writeProvenAddress,
} from '../../services/proven-addresses.js';
import {
	resolveSsoIdentity,
	toStoredUserInfo,
	updateIdentityAuthData,
} from './sso-identity.js';
import { listAccountProviders } from './account-logins.js';
import { fetchEmailByAddress, isAddressProven } from './stored-user-emails.js';
import {
	fetchIdentityByKindValue,
	fetchIdentityById,
} from './stored-user-identities.js';

const mockedDeps = vi.hoisted(() => {
	return {
		logger: { warn: vi.fn() },
		createUser: vi.fn(),
		updateUser: vi.fn(),
		createIdentity: vi.fn(),
		updateIdentity: vi.fn(),
		readSettings: vi.fn(),
	};
});

vi.mock('@directus/env', () => {
	return {
		useEnv: () => {
			return {
				AUTH_PROVIDERS: ['github', 'google', 'email'],
				AUTH_EMAIL_PROTOCOL: 'password',
				REAUTHENTICATION_TTL: '5m',
			};
		},
	};
});

vi.mock('../../logger/index.js', () => {
	return {
		useLogger: () => mockedDeps.logger,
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
				createOne: mockedDeps.createUser,
				updateOne: mockedDeps.updateUser,
			};
		}),
		readPublicRegistrationOrRefuse: vi.fn(),
		activateRegisteredUser: vi.fn(),
		removeSquattedAccess: vi.fn(),
	};
});

vi.mock('./account-logins.js', () => ({ listAccountProviders: vi.fn() }));

vi.mock('../../services/user-identities.js', () => {
	return {
		systemIdentitiesService: () => {
			return {
				createOne: mockedDeps.createIdentity,
				updateOne: mockedDeps.updateIdentity,
			};
		},
	};
});

vi.mock('../../services/settings.js', () => {
	return {
		SettingsService: vi.fn(function () {
			return { readSingleton: mockedDeps.readSettings };
		}),
	};
});

vi.mock('../../services/auth-events.js', () => ({ recordAuthEvents: vi.fn() }));

vi.mock('../../utils/transaction.js', () => {
	return {
		transaction: vi.fn((trxKnex, runInTransaction) => runInTransaction(trxKnex)),
	};
});

vi.mock('../../services/proven-addresses.js', () => {
	return {
		recordClaimAndCreateHeldAddressError: vi.fn(),
		createHeldAddressError: vi.fn(),
		flagRenamedAddressContact: vi.fn(),
		mailLinkedIdentity: vi.fn(),
		writeProvenAddress: vi.fn(),
	};
});

vi.mock('./stored-user-emails.js', () => {
	return { fetchEmailByAddress: vi.fn(), isAddressProven: vi.fn() };
});

vi.mock('./stored-user-identities.js', async (importOriginal) => {
	return {
		...await importOriginal<object>(),
		fetchIdentityByKindValue: vi.fn(),
		fetchIdentityById: vi.fn(),
	};
});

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

describe('toStoredUserInfo', () => {
	test('keeps no user info when the provider sent none', () => {
		expect(toStoredUserInfo(null)).toBe(null);
	});

	test('drops every token claim', () => {
		expect(toStoredUserInfo({
			sub: 'ada-sub',
			email: 'ada@example.com',
			access_token: 'access',
			id_token: 'id',
			refresh_token: 'refresh',
			accessToken: 'access',
			idToken: 'id',
			refreshToken: 'refresh',
		})).toStrictEqual({ sub: 'ada-sub', email: 'ada@example.com' });
	});

	test('drops a token claim at any depth', () => {
		expect(toStoredUserInfo({
			sub: 'ada-sub',
			session: { id_token: 'id', expires: 1 },
			grants: [{ access_token: 'access', scope: 'profile' }],
		})).toStrictEqual({
			sub: 'ada-sub',
			session: { expires: 1 },
			grants: [{ scope: 'profile' }],
		});
	});

	test('drops a token claim of the flattened profile', () => {
		expect(toStoredUserInfo({
			'sub': 'ada-sub',
			'session.access_token': 'access',
			'session.expires': 1,
			'grants.0.refreshToken': 'refresh',
		})).toStrictEqual({ 'sub': 'ada-sub', 'session.expires': 1 });
	});
});

describe('updateIdentityAuthData', () => {
	test('writes the rotated refresh token on the identity', async () => {
		await updateIdentityAuthData(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			'identity-1',
			'{"refreshToken":"rotated"}',
		);

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-1',
			{ auth_data: '{"refreshToken":"rotated"}' },
		]]);
	});
});


describe('resolveSsoIdentity for a login', () => {
	test('never creates an account for an unknown subject', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);
		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce(undefined);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { first_name: 'Ada' },
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([[
			'[OAuth2] No user holds this identity of provider "github"',
		]]);

		expect(readPublicRegistrationOrRefuse).not.toHaveBeenCalled();
		expect(mockedDeps.createUser).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
		expect(mockedDeps.updateIdentity).not.toHaveBeenCalled();
	});

	test('syncs the known identity and the address it proves', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
			kind: 'github',
			value: 'ada-sub',
			email: null,
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
			email: 'email-1',
		} as any);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce(undefined);
		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-1');

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: { sub: 'ada-sub', access_token: 'access' },
				scope: 'read:user',
				updatePayload: {
					email: 'ada@example.com',
					role: 'mapped-role',
					auth_data: '{"refreshToken":"next"}',
				},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null, ip: '203.0.113.7' },
		)).resolves.toStrictEqual({
			id: 'identity-1',
			user: 'known-user',
			email: 'email-1',
		});

		// 2: a login never rewrites the role, the register alone maps it
		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'known-user', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			'known-user',
			'ada@example.com',
			'github',
		]]);

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-1',
			{
				user_info: { sub: 'ada-sub' },
				scope: 'read:user',
				auth_data: '{"refreshToken":"next"}',
				email: 'email-1',
			},
			{ bypassEmitAction: expect.any(Function) },
		]]);

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();

		expect(recordAuthEvents).not.toHaveBeenCalled();
	});

	test('rewrites no unchanged address of the identity (rule 15 B)', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
			email: 'email-1',
		} as any);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'known-user',
			address: 'ada@example.com',
		} as any);

		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-1');

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: { auth_data: '{"refreshToken":"next"}' },
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		);

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-1',
			{
				user_info: null,
				scope: null,
				auth_data: '{"refreshToken":"next"}',
			},
			{ bypassEmitAction: expect.any(Function) },
		]]);
	});

	test('logs in and leaves its address on the other account', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
			email: 'email-1',
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
		} as any);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-2',
			user: 'other-user',
			address: 'ada@example.com',
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		)).resolves.toStrictEqual({ id: 'identity-1', user: 'known-user' });

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([[
			'[OAuth2] The address of a login of the account "known-user" is on the'
			+ ' account "other-user": left there',
		]]);

		expect(writeProvenAddress).not.toHaveBeenCalled();

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-1',
			{ user_info: null, scope: null },
			{ bypassEmitAction: expect.any(Function) },
		]]);
	});

	test('counts an unvouched address as none when not required', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
			email: null,
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'eve-sub',
				email: 'ann@example.com',
				requireVerifiedEmail: false,
				emailVerifiedClaim: false,
				userInfo: { sub: 'eve-sub' },
				scope: 'read:user',
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		);

		expect(fetchEmailByAddress).not.toHaveBeenCalled();
		expect(writeProvenAddress).not.toHaveBeenCalled();

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-1',
			{ user_info: { sub: 'eve-sub' }, scope: 'read:user' },
			{ bypassEmitAction: expect.any(Function) },
		]]);
	});

	test.each([
		{
			publicRegistration: true,
			message: 'GitHub doesn\'t vouch for "ann@example.com". Sign in with an'
				+ ' external provider that verified your email (Google) or with a'
				+ ' password, please.',
		},
		{
			publicRegistration: false,
			message: 'GitHub doesn\'t vouch for "ann@example.com". Sign in with an'
				+ ' external provider that verified your email (Google), please.',
		},
	])(
		'refuses an unvouched address, registration open: $publicRegistration',
		async ({ publicRegistration, message }) => {
			mockedDeps.readSettings.mockResolvedValueOnce({
				public_registration: publicRegistration,
			});

			await expect(resolveSsoIdentity(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					logPrefix: '[OAuth2]',
					provider: 'github',
					identifier: 'eve-sub',
					email: 'ann@example.com',
					requireVerifiedEmail: true,
					emailVerifiedClaim: 'false',
					userInfo: null,
					scope: null,
					updatePayload: {},
					createPayload: {},
					hookMeta: {},
					allowPublicRegistration: true,
				},
				{ purpose: 'login', accountUserId: null },
			)).rejects.toMatchObject({
				code: 'ADDRESS_NOT_VOUCHED',
				status: 403,
				message,
				extensions: {
					provider: 'github',
					address: 'ann@example.com',
					publicRegistration,
				},
			});

			expect(mockedDeps.readSettings.mock.calls).toStrictEqual([
				[{ fields: ['public_registration'] }],
			]);

			expect(fetchIdentityByKindValue).not.toHaveBeenCalled();
		},
	);

	test('refuses a login bringing no address (176 A)', async () => {
		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: true,
				emailVerifiedClaim: undefined,
				userInfo: null,
				scope: 'read:user',
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		)).rejects.toMatchObject({
			code: 'ADDRESS_NOT_PROVIDED',
			status: 403,
			message: 'GitHub sent no email address. Add one in GitHub and verify it,'
				+ ' then sign in again.',
			extensions: { provider: 'github' },
		});

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([[
			'[OAuth2] Provider "github" sent no email for the scope "read:user"',
		]]);

		expect(fetchIdentityByKindValue).not.toHaveBeenCalled();
	});

	test('updates with what the auth.update hook returns', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
			kind: 'github',
			value: 'ada-sub',
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		vi.mocked(emitter.emitFilter).mockResolvedValueOnce({
			title: 'Engineer',
		});

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[LDAP]',
				provider: 'ldap',
				identifier: 'cn=ada,ou=users,dc=example',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: { first_name: 'Ada' },
				createPayload: {},
				hookMeta: { provider: 'ldap' },
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		)).resolves.toStrictEqual({ id: 'identity-1', user: 'known-user' });

		expect(vi.mocked(emitter.emitFilter).mock.calls).toStrictEqual([[
			'auth.update',
			{ first_name: 'Ada' },
			{ provider: 'ldap' },
			{
				database: mockedKnex,
				schema: { collections: {}, relations: [] },
				accountability: null,
			},
		]]);

		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([
			[
				'known-user',
				{ title: 'Engineer' },
				{ bypassEmitAction: expect.any(Function) },
			],
		]);
	});

	test('keeps the role of an account another provider created', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'known-user',
			kind: 'github',
			value: 'ada-sub',
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: { role: 'mapped-role', first_name: 'Ada' },
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		);

		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([
			[
				'known-user',
				{ first_name: 'Ada' },
				{ bypassEmitAction: expect.any(Function) },
			],
		]);

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-2',
			{ user_info: null, scope: null },
			{ bypassEmitAction: expect.any(Function) },
		]]);
	});

	test('writes the account, the address and the identity at once', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
			email: 'email-1',
		} as any);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce(undefined);
		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-2');

		vi.mocked(transaction).mockImplementationOnce((_trxKnex, runInTransaction) => {
			// as: the mocked writes only pass the transaction on
			return runInTransaction('trx' as any);
		});

		await resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@new.example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: { first_name: 'Ada' },
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		);

		expect(vi.mocked(UsersService).mock.calls).toStrictEqual([
			[{ knex: 'trx', schema: { collections: {}, relations: [] } }],
		]);

		expect(vi.mocked(writeProvenAddress).mock.calls[0]![0].knex).toBe('trx');

		expect(vi.mocked(flagRenamedAddressContact).mock.calls[0]![0].knex)
			.toBe('trx');

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-1',
			{ user_info: null, scope: null, email: 'email-2' },
			{ bypassEmitAction: expect.any(Function) },
		]]);
	});
});

describe('resolveSsoIdentity joining an account by its address', () => {
	test('adds the identity to the account that proved it (173.2.1 A)', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'ada',
			address: 'ada@example.com',
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(true);

		knexTracker.on.select('directus_users').response({ status: 'active' });
		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-1');
		mockedDeps.createIdentity.mockResolvedValueOnce('identity-2');

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'ada',
			email: 'email-1',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: { role: 'mapped-role', first_name: 'Ada' },
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null, ip: '203.0.113.7' },
		)).resolves.toStrictEqual({
			id: 'identity-2',
			user: 'ada',
			email: 'email-1',
		});

		expect(mockedDeps.createIdentity.mock.calls).toStrictEqual([[{
			user: 'ada',
			kind: 'github',
			value: 'ada-sub',
			email: 'email-1',
			auth_data: null,
			user_info: null,
			scope: null,
		}, { bypassEmitAction: expect.any(Function) }]]);

		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([
			[
				'ada',
				{ first_name: 'Ada' },
				{ bypassEmitAction: expect.any(Function) },
			],
		]);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'ada', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'identity_link',
				address: 'ada@example.com',
				to_user: 'ada',
			}],
		]]);

		expect(vi.mocked(mailLinkedIdentity).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				ip: '203.0.113.7',
			},
			'ada',
			{ provider: 'github', address: 'ada@example.com' },
		]]);
	});

	test('joins no suspended account', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'ada',
			address: 'ada@example.com',
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(true);

		knexTracker.on.select('directus_users').response({ status: 'suspended' });

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		)).rejects.toStrictEqual(new UserSuspendedError());

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
		expect(recordAuthEvents).not.toHaveBeenCalled();
		expect(mailLinkedIdentity).not.toHaveBeenCalled();
	});

	test('claims an unproven address, offering a new account', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'squatter',
			address: 'ada@example.com',
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(false);

		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: true,
			public_registration_email_filter: null,
		});

		vi.mocked(recordClaimAndCreateHeldAddressError)
			.mockResolvedValueOnce(new Error('claimed'));

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {
					provider: 'github',
					first_name: 'Ada',
					email: 'ada@example.com',
					external_identifier: 'ada-sub',
					auth_data: '{"refreshToken":"first"}',
				},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null, ip: '203.0.113.7' },
		)).rejects.toStrictEqual(new Error('claimed'));

		expect(vi.mocked(recordClaimAndCreateHeldAddressError).mock.calls)
			.toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: null, ip: '203.0.113.7' },
				bypassEmitAction: undefined,
			},
			{
				id: 'email-1',
				user: 'squatter',
				address: 'ada@example.com',
			},
			{
				canRegister: true,
				identity: {
					kind: 'github',
					value: 'ada-sub',
					account: { first_name: 'Ada', role: 'public-role' },
				},
			},
		]]);

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('claims an unproven address with registration closed', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'squatter',
			address: 'ada@example.com',
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(false);

		vi.mocked(readPublicRegistrationOrRefuse).mockRejectedValueOnce(
			new ForbiddenError({ reason: 'Public registration is disabled' }),
		);

		vi.mocked(recordClaimAndCreateHeldAddressError)
			.mockResolvedValueOnce(new Error('claimed'));

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: false,
			},
			{ purpose: 'login', accountUserId: null, ip: '203.0.113.7' },
		)).rejects.toStrictEqual(new Error('claimed'));

		expect(vi.mocked(recordClaimAndCreateHeldAddressError).mock.calls)
			.toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: null, ip: '203.0.113.7' },
				bypassEmitAction: undefined,
			},
			{
				id: 'email-1',
				user: 'squatter',
				address: 'ada@example.com',
			},
			{
				canRegister: false,
				identity: { kind: 'github', value: 'ada-sub' },
			},
		]]);
	});

	test('rethrows a settings read that fails', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'squatter',
			address: 'ada@example.com',
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(false);

		vi.mocked(readPublicRegistrationOrRefuse)
			.mockRejectedValueOnce(new Error('connection lost'));

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		)).rejects.toStrictEqual(new Error('connection lost'));

		expect(recordClaimAndCreateHeldAddressError).not.toHaveBeenCalled();
	});

	test('verifies the unproven contact address as a reset (469 A)', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'ada',
			address: 'ada@example.com',
			contact: true,
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(false);

		knexTracker.on.select('directus_users').response({
			status: 'unverified',
			tfa_secret: null,
		});

		vi.mocked(listAccountProviders).mockResolvedValueOnce(['email']);
		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-1');
		mockedDeps.createIdentity.mockResolvedValueOnce('identity-2');

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'ada',
			email: 'email-1',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'google',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null, ip: '203.0.113.7' },
		)).resolves.toStrictEqual({
			id: 'identity-2',
			user: 'ada',
			email: 'email-1',
		});

		expect(recordClaimAndCreateHeldAddressError).not.toHaveBeenCalled();

		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([[
			'ada',
			{ password: null },
			{ bypassEmitAction: expect.any(Function) },
		]]);

		expect(vi.mocked(activateRegisteredUser).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				ip: '203.0.113.7',
				bypassEmitAction: expect.any(Function),
			},
			'ada',
		]]);

		expect(vi.mocked(removeSquattedAccess).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'ada', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			null,
			{ id: 'ada', email: 'ada@example.com' },
		]]);

		expect(mockedDeps.createIdentity.mock.calls).toStrictEqual([[{
			user: 'ada',
			kind: 'google',
			value: 'ada-sub',
			email: 'email-1',
			auth_data: null,
			user_info: null,
			scope: null,
		}, { bypassEmitAction: expect.any(Function) }]]);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'ada', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'identity_link',
				address: 'ada@example.com',
				to_user: 'ada',
			}],
		]]);

		expect(vi.mocked(mailLinkedIdentity).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				ip: '203.0.113.7',
			},
			'ada',
			{ provider: 'google', address: 'ada@example.com' },
		]]);
	});

	test('resets no suspended account by its contact address', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'ada',
			address: 'ada@example.com',
			contact: true,
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(false);

		knexTracker.on.select('directus_users').response({
			status: 'suspended',
			tfa_secret: null,
		});

		vi.mocked(listAccountProviders).mockResolvedValueOnce(['email']);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'google',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', accountUserId: null },
		)).rejects.toStrictEqual(new UserSuspendedError());

		expect(mockedDeps.updateUser).not.toHaveBeenCalled();
		expect(removeSquattedAccess).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('claims an unproven address, not the contact one (469 C)', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'squatter',
			address: 'ada@example.com',
			contact: false,
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(false);

		vi.mocked(readPublicRegistrationOrRefuse).mockRejectedValueOnce(
			new ForbiddenError({ reason: 'Public registration is disabled' }),
		);

		vi.mocked(recordClaimAndCreateHeldAddressError)
			.mockResolvedValueOnce(new Error('claimed'));

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'google',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: false,
			},
			{ purpose: 'login', accountUserId: null, ip: '203.0.113.7' },
		)).rejects.toStrictEqual(new Error('claimed'));

		expect(vi.mocked(recordClaimAndCreateHeldAddressError).mock.calls)
			.toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: null, ip: '203.0.113.7' },
				bypassEmitAction: undefined,
			},
			{
				id: 'email-1',
				user: 'squatter',
				address: 'ada@example.com',
				contact: false,
			},
			{
				canRegister: false,
				identity: { kind: 'google', value: 'ada-sub' },
			},
		]]);

		expect(mockedDeps.updateUser).not.toHaveBeenCalled();
		expect(removeSquattedAccess).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('claims the contact address of an account behind a TFA', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'squatter',
			address: 'ada@example.com',
			contact: true,
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(false);

		knexTracker.on.select('directus_users').response({
			status: 'unverified',
			tfa_secret: 'TFA-SECRET',
		});

		vi.mocked(readPublicRegistrationOrRefuse).mockRejectedValueOnce(
			new ForbiddenError({ reason: 'Public registration is disabled' }),
		);

		vi.mocked(recordClaimAndCreateHeldAddressError)
			.mockResolvedValueOnce(new Error('claimed'));

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'google',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: false,
			},
			{ purpose: 'login', accountUserId: null, ip: '203.0.113.7' },
		)).rejects.toStrictEqual(new Error('claimed'));

		expect(vi.mocked(recordClaimAndCreateHeldAddressError).mock.calls)
			.toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: null, ip: '203.0.113.7' },
				bypassEmitAction: undefined,
			},
			{
				id: 'email-1',
				user: 'squatter',
				address: 'ada@example.com',
				contact: true,
			},
			{
				canRegister: false,
				identity: { kind: 'google', value: 'ada-sub' },
			},
		]]);

		expect(mockedDeps.updateUser).not.toHaveBeenCalled();
		expect(removeSquattedAccess).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('claims the contact address of an account with another login', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'squatter',
			address: 'ada@example.com',
			contact: true,
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(false);

		knexTracker.on.select('directus_users').response({
			status: 'unverified',
			tfa_secret: null,
		});

		vi.mocked(listAccountProviders).mockResolvedValueOnce(['github', 'email']);

		vi.mocked(readPublicRegistrationOrRefuse).mockRejectedValueOnce(
			new ForbiddenError({ reason: 'Public registration is disabled' }),
		);

		vi.mocked(recordClaimAndCreateHeldAddressError)
			.mockResolvedValueOnce(new Error('claimed'));

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'google',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: false,
			},
			{ purpose: 'login', accountUserId: null, ip: '203.0.113.7' },
		)).rejects.toStrictEqual(new Error('claimed'));

		expect(vi.mocked(recordClaimAndCreateHeldAddressError).mock.calls)
			.toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: null, ip: '203.0.113.7' },
				bypassEmitAction: undefined,
			},
			{
				id: 'email-1',
				user: 'squatter',
				address: 'ada@example.com',
				contact: true,
			},
			{
				canRegister: false,
				identity: { kind: 'google', value: 'ada-sub' },
			},
		]]);

		expect(mockedDeps.updateUser).not.toHaveBeenCalled();
		expect(removeSquattedAccess).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});
});

describe('resolveSsoIdentity for a reauthenticate (155 A)', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	test('refuses a reauthenticate naming no account', async () => {
		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[openid:google]',
				provider: 'google',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', accountUserId: null },
		)).rejects.toStrictEqual(
			new Error('A reauthenticate names the account it proves'),
		);

		expect(fetchIdentityByKindValue).not.toHaveBeenCalled();
	});

	test('refuses an identity of another account', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'bob',
			kind: 'google',
			value: 'bob-sub',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[openid:google]',
				provider: 'google',
				identifier: 'bob-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				authTime: 1_764_460_790,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', accountUserId: 'ada' },
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([
			['[openid:google] The identity is not one of the account "ada"'],
		]);

		expect(mockedDeps.updateIdentity).not.toHaveBeenCalled();
	});

	test('joins no unknown identity by its address', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[openid:google]',
				provider: 'google',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				authTime: 1_764_460_790,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', accountUserId: 'ada' },
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(fetchEmailByAddress).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('refuses a provider login older than REAUTHENTICATION_TTL', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValue({
			id: 'identity-1',
			user: 'ada',
			kind: 'google',
			value: 'ada-sub',
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'ada',
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[openid:google]',
				provider: 'google',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				authTime: 1_764_460_499,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', accountUserId: 'ada' },
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([
			[
				'[openid:google] The provider\'s login at auth_time 1764460499 is'
				+ ' older than REAUTHENTICATION_TTL',
			],
		]);
	});

	test('proves the account with a login within REAUTHENTICATION_TTL', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValue({
			id: 'identity-1',
			user: 'ada',
			kind: 'google',
			value: 'ada-sub',
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'ada',
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[openid:google]',
				provider: 'google',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				authTime: 1_764_460_500,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', accountUserId: 'ada' },
		)).resolves.toStrictEqual({ id: 'identity-1', user: 'ada' });

		expect(mockedDeps.logger.warn).not.toHaveBeenCalled();
	});

	test('refuses a provider that sends no auth_time (4 A)', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValue({
			id: 'identity-1',
			user: 'ada',
			kind: 'github',
			value: 'ada-sub',
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'ada',
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', accountUserId: 'ada' },
		)).rejects.toStrictEqual(new ReauthenticationRequiredError());
	});
});

describe('resolveSsoIdentity for a link', () => {
	test('refuses a link naming no account', async () => {
		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', accountUserId: null },
		)).rejects.toStrictEqual(
			new Error('A link names the account it adds the identity to'),
		);

		expect(fetchIdentityByKindValue).not.toHaveBeenCalled();
	});

	test.each(['suspended', 'invited', 'draft', 'archived'])(
		'refuses a link for a %s account (point 38 A)',
		async (userStatus) => {
			knexTracker.on.select('directus_users')
				.response({ status: userStatus });

			await expect(resolveSsoIdentity(
				{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
				{
					logPrefix: '[OAuth2]',
					provider: 'github',
					identifier: 'ada-sub',
					email: 'ada@example.com',
					requireVerifiedEmail: true,
					emailVerifiedClaim: true,
					userInfo: null,
					scope: null,
					updatePayload: {},
					createPayload: {},
					hookMeta: {},
					allowPublicRegistration: true,
				},
				{ purpose: 'link', accountUserId: 'session-user' },
			)).rejects.toStrictEqual(new UserSuspendedError());

			expect(fetchIdentityByKindValue).not.toHaveBeenCalled();
			expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
			expect(mockedDeps.updateIdentity).not.toHaveBeenCalled();
			expect(mockedDeps.updateUser).not.toHaveBeenCalled();
		},
	);

	test('refuses an identity another account holds', async () => {
		knexTracker.on.select('directus_users').response({ status: 'active' });

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'other-user',
			kind: 'github',
			value: 'ada-sub',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', accountUserId: 'session-user' },
		)).rejects.toStrictEqual(new RecordNotUniqueError({
			collection: 'directus_user_identities',
			field: 'value',
			value: null,
		}));

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
		expect(mockedDeps.updateIdentity).not.toHaveBeenCalled();
	});

	test('refuses an address another account proved (180.1 A)', async () => {
		knexTracker.on.select('directus_users').response({ status: 'active' });

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'other-user',
			address: 'ada@example.com',
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(true);

		vi.mocked(createHeldAddressError).mockResolvedValueOnce(new Error('held'));

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', accountUserId: 'session-user' },
		)).rejects.toStrictEqual(new Error('held'));

		expect(vi.mocked(createHeldAddressError).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				ip: null,
			},
			{
				id: 'email-1',
				user: 'other-user',
				address: 'ada@example.com',
			},
		]]);

		expect(recordClaimAndCreateHeldAddressError).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('claims an address another account holds unproven', async () => {
		knexTracker.on.select('directus_users').response({ status: 'active' });

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'squatter',
			address: 'ada@example.com',
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(false);

		vi.mocked(recordClaimAndCreateHeldAddressError)
			.mockResolvedValueOnce(new Error('claimed'));

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', accountUserId: 'session-user', ip: '203.0.113.7' },
		)).rejects.toStrictEqual(new Error('claimed'));

		expect(vi.mocked(recordClaimAndCreateHeldAddressError).mock.calls)
			.toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'session-user', ip: '203.0.113.7' },
				bypassEmitAction: undefined,
			},
			{
				id: 'email-1',
				user: 'squatter',
				address: 'ada@example.com',
			},
			{
				takeBackTo: 'session-user',
				canRegister: false,
				identity: { kind: 'github', value: 'ada-sub' },
			},
		]]);

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('adds its identity and address to the session account', async () => {
		knexTracker.on.select('directus_users').response({ status: 'active' });

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'session-user',
			address: 'ada@example.com',
		} as any);

		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-1');
		mockedDeps.createIdentity.mockResolvedValueOnce('identity-2');

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'session-user',
			kind: 'github',
			value: 'ada-sub',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: { sub: 'ada-sub', access_token: 'access' },
				scope: 'read:user',
				updatePayload: {
					email: 'ada@example.com',
					role: 'mapped-role',
					first_name: 'Ada',
					auth_data: '{"refreshToken":"first"}',
				},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', accountUserId: 'session-user', ip: '203.0.113.7' },
		)).resolves.toStrictEqual({
			id: 'identity-2',
			user: 'session-user',
			kind: 'github',
			value: 'ada-sub',
		});

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'session-user', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			'session-user',
			'ada@example.com',
			'github',
		]]);

		expect(mockedDeps.createIdentity.mock.calls).toStrictEqual([[{
			user: 'session-user',
			kind: 'github',
			value: 'ada-sub',
			email: 'email-1',
			auth_data: '{"refreshToken":"first"}',
			user_info: { sub: 'ada-sub' },
			scope: 'read:user',
		}, { bypassEmitAction: expect.any(Function) }]]);

		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([
			[
				'session-user',
				{ first_name: 'Ada' },
				{ bypassEmitAction: expect.any(Function) },
			],
		]);

		expect(vi.mocked(fetchIdentityById).mock.calls).toStrictEqual([
			[mockedKnex, 'identity-2'],
		]);

		// 431 A: a new way into the account, whatever address it brings
		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'session-user', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'identity_link',
				address: 'ada@example.com',
				to_user: 'session-user',
			}],
		]]);

		expect(mailLinkedIdentity).not.toHaveBeenCalled();
	});

	test('records the login of an address no account holds (431 A)', async () => {
		knexTracker.on.select('directus_users').response({ status: 'active' });

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);
		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce(undefined);
		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-2');
		mockedDeps.createIdentity.mockResolvedValueOnce('identity-2');

		await resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'new@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: { sub: 'ada-sub' },
				scope: 'read:user',
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', accountUserId: 'session-user', ip: '203.0.113.7' },
		);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'session-user', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'identity_link',
				address: 'new@example.com',
				to_user: 'session-user',
			}],
		]]);
	});

	test('links without an address its provider does not vouch for', async () => {
		knexTracker.on.select('directus_users').response({ status: 'active' });

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);
		mockedDeps.createIdentity.mockResolvedValueOnce('identity-2');

		await resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'eve-sub',
				email: 'ann@example.com',
				requireVerifiedEmail: false,
				emailVerifiedClaim: undefined,
				userInfo: { sub: 'eve-sub' },
				scope: 'read:user',
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', accountUserId: 'session-user' },
		);

		expect(writeProvenAddress).not.toHaveBeenCalled();
		expect(mockedDeps.updateUser).not.toHaveBeenCalled();

		expect(mockedDeps.createIdentity.mock.calls).toStrictEqual([[{
			user: 'session-user',
			kind: 'github',
			value: 'eve-sub',
			email: null,
			auth_data: null,
			user_info: { sub: 'eve-sub' },
			scope: 'read:user',
		}, { bypassEmitAction: expect.any(Function) }]]);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'session-user', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'identity_link',
				address: null,
				to_user: 'session-user',
			}],
		]]);
	});

	test('syncs an identity the session account already holds', async () => {
		knexTracker.on.select('directus_users').response({ status: 'active' });

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'session-user',
			kind: 'github',
			value: 'ada-sub',
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'session-user',
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', accountUserId: 'session-user' },
		)).resolves.toStrictEqual({ id: 'identity-2', user: 'session-user' });

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-2',
			{ user_info: null, scope: null },
			{ bypassEmitAction: expect.any(Function) },
		]]);

		expect(recordAuthEvents).not.toHaveBeenCalled();

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});
});

describe('resolveSsoIdentity for a register', () => {
	test('refuses when public registration is closed', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockRejectedValueOnce(
			new ForbiddenError({ reason: 'Public registration is disabled' }),
		);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { first_name: 'Ada' },
				hookMeta: {},
				allowPublicRegistration: false,
			},
			{ purpose: 'register', accountUserId: null },
		)).rejects.toStrictEqual(
			new ForbiddenError({ reason: 'Public registration is disabled' }),
		);

		expect(vi.mocked(readPublicRegistrationOrRefuse).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				ip: null,
			},
			false,
		]]);

		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('refuses an unvouched address', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		mockedDeps.readSettings.mockResolvedValueOnce({ public_registration: true });

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'register', accountUserId: null },
		)).rejects.toMatchObject({
			code: 'ADDRESS_NOT_VOUCHED',
			status: 403,
			message: 'GitHub doesn\'t vouch for "ada@example.com". Sign in with an'
				+ ' external provider that verified your email (Google) or with a'
				+ ' password, please.',
			extensions: {
				provider: 'github',
				address: 'ada@example.com',
				publicRegistration: true,
			},
		});

		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('refuses an identity an account holds already', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'ada',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'register', accountUserId: null },
		)).rejects.toStrictEqual(new InvalidProviderError());

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([
			['[OAuth2] Failed to register user. User not unique'],
		]);

		expect(fetchEmailByAddress).not.toHaveBeenCalled();
		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('logs in to the account that proved its address', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);

		vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
			id: 'email-1',
			user: 'ada',
			address: 'ada@example.com',
		} as any);

		vi.mocked(isAddressProven).mockResolvedValueOnce(true);

		knexTracker.on.select('directus_users').response({ status: 'active' });
		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-1');
		mockedDeps.createIdentity.mockResolvedValueOnce('identity-2');

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'ada',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'register', accountUserId: null },
		)).resolves.toStrictEqual({ id: 'identity-2', user: 'ada' });

		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('refuses an address the email filter rejects (point 2 A)', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: {
				email: { _ends_with: '@corp.test' },
			},
		});

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'eve-sub',
				email: 'eve@else.test',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { email: 'eve@else.test' },
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', accountUserId: null },
		)).rejects.toStrictEqual(new ForbiddenError({ reason: 'Invalid payload' }));

		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('refuses no address when the filter wants it verified (81 C)', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: {
				email_verified: { _eq: true },
			},
		});

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'eve-sub',
				email: 'eve@corp.test',
				requireVerifiedEmail: false,
				emailVerifiedClaim: 'false',
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { email: 'eve@corp.test' },
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', accountUserId: null },
		)).rejects.toStrictEqual(new ForbiddenError({ reason: 'Invalid payload' }));

		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('creates the account, its address and its identity', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: true,
			public_registration_email_filter: {
				_and: [
					{ email: { _ends_with: '@example.com' } },
					{ email_verified: { _eq: true } },
				],
			},
		});

		vi.mocked(fetchIdentityByKindValue)
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({ id: 'identity-1', user: 'new-user' } as any);

		mockedDeps.createUser.mockResolvedValueOnce('new-user');
		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-1');

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'new-user',
			email: 'email-1',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				requireVerifiedEmail: true,
				emailVerifiedClaim: true,
				userInfo: { sub: 'ada-sub', id_token: 'id' },
				scope: 'read:user',
				updatePayload: {},
				createPayload: {
					provider: 'github',
					first_name: 'Ada',
					email: 'ada@example.com',
					external_identifier: 'ada-sub',
					auth_data: '{"refreshToken":"first"}',
				},
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', accountUserId: null, ip: '203.0.113.7' },
		)).resolves.toStrictEqual({
			id: 'identity-1',
			user: 'new-user',
			email: 'email-1',
		});

		expect(mockedDeps.createUser.mock.calls).toStrictEqual([[{
			first_name: 'Ada',
			role: 'public-role',
			emails: [{
				address: 'ada@example.com',
				contact: true,
			}],
			identities: [{
				kind: 'github',
				value: 'ada-sub',
				auth_data: '{"refreshToken":"first"}',
				user_info: { sub: 'ada-sub' },
				scope: 'read:user',
			}],
		}, { bypassEmitAction: expect.any(Function) }]]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'new-user', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			'new-user',
			'ada@example.com',
			'github',
		]]);

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([
			[
				'identity-1',
				{ email: 'email-1' },
				{ bypassEmitAction: expect.any(Function) },
			],
		]);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: mockedKnex,
				schema: { collections: {}, relations: [] },
				requester: { user: 'new-user', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'address_register',
				address: 'ada@example.com',
				to_user: 'new-user',
			}],
		]]);

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('creates an account with no address, keeping its mapped role', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		vi.mocked(fetchIdentityByKindValue)
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({ id: 'identity-1', user: 'new-user' } as any);

		mockedDeps.createUser.mockResolvedValueOnce('new-user');

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { role: 'mapped-role' },
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', accountUserId: null },
		)).resolves.toStrictEqual({ id: 'identity-1', user: 'new-user' });

		expect(mockedDeps.createUser.mock.calls).toStrictEqual([[{
			role: 'mapped-role',
			identities: [{
				kind: 'github',
				value: 'ada-sub',
				auth_data: null,
				user_info: null,
				scope: null,
			}],
		}, { bypassEmitAction: expect.any(Function) }]]);

		expect(mockedDeps.updateIdentity).not.toHaveBeenCalled();
		expect(recordAuthEvents).not.toHaveBeenCalled();
	});

	test('refuses an identity another account took first', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: null,
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		const takenError = new RecordNotUniqueError({
			collection: 'directus_user_identities',
			field: 'value',
			value: 'ada-sub',
		});

		mockedDeps.createUser.mockRejectedValueOnce(takenError);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'register', accountUserId: null },
		)).rejects.toStrictEqual(new InvalidProviderError());

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([
			[takenError, '[OAuth2] Failed to register user. User not unique'],
		]);
	});

	test('creates with what the auth.create hook returns', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		vi.mocked(emitter.emitFilter).mockResolvedValueOnce({
			external_identifier: 'cn=john,ou=users,dc=example',
			email: 'john@corp.test',
			status: 'draft',
		});

		vi.mocked(fetchIdentityByKindValue)
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({ id: 'identity-1', user: 'new-user' } as any);

		mockedDeps.createUser.mockResolvedValueOnce('new-user');
		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-1');

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'new-user',
			kind: 'ldap',
			value: 'cn=john,ou=users,dc=example',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[LDAP]',
				provider: 'ldap',
				identifier: 'cn=jdoe,ou=users,dc=example',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {
					provider: 'ldap',
					first_name: 'John',
					external_identifier: 'cn=jdoe,ou=users,dc=example',
				},
				hookMeta: { provider: 'ldap' },
				allowPublicRegistration: true,
			},
			{ purpose: 'register', accountUserId: null },
		)).resolves.toStrictEqual({
			id: 'identity-1',
			user: 'new-user',
			kind: 'ldap',
			value: 'cn=john,ou=users,dc=example',
		});

		expect(vi.mocked(emitter.emitFilter).mock.calls).toStrictEqual([[
			'auth.create',
			{
				provider: 'ldap',
				first_name: 'John',
				external_identifier: 'cn=jdoe,ou=users,dc=example',
				email: undefined,
				role: 'public-role',
			},
			{ provider: 'ldap' },
			{
				database: mockedKnex,
				schema: { collections: {}, relations: [] },
				accountability: null,
			},
		]]);

		expect(vi.mocked(fetchIdentityByKindValue).mock.calls).toStrictEqual([
			[mockedKnex, 'ldap', 'cn=jdoe,ou=users,dc=example'],
			[mockedKnex, 'ldap', 'cn=john,ou=users,dc=example'],
		]);

		expect(mockedDeps.createUser.mock.calls).toStrictEqual([[{
			status: 'draft',
			emails: [{
				address: 'john@corp.test',
				contact: true,
			}],
			identities: [{
				kind: 'ldap',
				value: 'cn=john,ou=users,dc=example',
				auth_data: null,
				user_info: null,
				scope: null,
			}],
		}, { bypassEmitAction: expect.any(Function) }]]);
	});

	test('rethrows any other create failure', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: null,
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		mockedDeps.createUser.mockRejectedValueOnce(
			new InvalidPayloadError({ reason: 'Bad email' }),
		);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'register', accountUserId: null },
		)).rejects.toStrictEqual(
			new InvalidPayloadError({ reason: 'Bad email' }),
		);

		expect(mockedDeps.logger.warn).not.toHaveBeenCalled();
	});

	test('fails on an account created without its identity', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: null,
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		mockedDeps.createUser.mockResolvedValueOnce('new-user');

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				requireVerifiedEmail: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'register', accountUserId: null },
		)).rejects.toStrictEqual(
			new Error('The user "new-user" was created without its identity'),
		);
	});
});
