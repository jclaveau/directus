import {
	ForbiddenError,
	InvalidCredentialsError,
	InvalidPayloadError,
	InvalidProviderError,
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
import { readPublicRegistrationOrRefuse } from '../../services/users.js';
import {
	flushResponseCacheAfterCommit,
} from '../../utils/clear-caches-after-commit.js';
import {
	resolveSsoIdentity,
	toStoredUserInfo,
	updateIdentityAuthData,
} from './sso-identity.js';
import { fetchIdentityByKindValue, fetchIdentityById } from './user-identities.js';

const mockedDeps = vi.hoisted(() => {
	return {
		logger: { warn: vi.fn() },
		createUser: vi.fn(),
		updateUser: vi.fn(),
		createIdentity: vi.fn(),
		updateIdentity: vi.fn(),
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

vi.mock('../../cache.js', () => {
	return {
		getCache: () => ({ cache: 'response-cache' }),
	};
});

vi.mock('../../utils/clear-caches-after-commit.js', () => {
	return {
		flushResponseCacheAfterCommit: vi.fn(),
	};
});

vi.mock('../../utils/transaction.js', () => {
	return {
		transaction: vi.fn((trxKnex, runInTransaction) => runInTransaction(trxKnex)),
	};
});

vi.mock('./user-identities.js', async (importOriginal) => {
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

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { first_name: 'Ada' },
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', linkUserId: null },
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([[
			'[OAuth2] No user holds this identity of provider "github"',
		]]);

		expect(readPublicRegistrationOrRefuse).not.toHaveBeenCalled();
		expect(mockedDeps.createUser).not.toHaveBeenCalled();
		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
		expect(mockedDeps.updateIdentity).not.toHaveBeenCalled();
	});

	test('syncs the known identity and adds no email identity', async () => {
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

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				emailUnverified: false,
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
			{ purpose: 'login', linkUserId: null },
		)).resolves.toStrictEqual({ id: 'identity-1', user: 'known-user' });

		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([
			['known-user', { role: 'mapped-role' }],
		]);

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-1',
			{
				email: 'ada@example.com',
				user_info: { sub: 'ada-sub' },
				scope: 'read:user',
				auth_data: '{"refreshToken":"next"}',
			},
		]]);

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();

		expect(vi.mocked(flushResponseCacheAfterCommit).mock.calls).toStrictEqual([
			[mockedKnex, 'response-cache'],
		]);
	});

	test('stores no address the provider does not vouch for (93 B\')', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
			kind: 'github',
			value: 'eve-sub',
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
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
				emailUnverified: true,
				userInfo: { sub: 'eve-sub' },
				scope: 'read:user',
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', linkUserId: null },
		);

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-1',
			{
				email: null,
				user_info: { sub: 'eve-sub' },
				scope: 'read:user',
			},
		]]);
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
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: { first_name: 'Ada' },
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'login', linkUserId: null },
		)).resolves.toStrictEqual({ id: 'identity-1', user: 'known-user' });

		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([
			['known-user', { title: 'Engineer' }],
		]);
	});

	test('flushes nothing when the address did not change (point 3 A)', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
			kind: 'github',
			value: 'ada-sub',
			email: 'ada@example.com',
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'known-user',
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: { auth_data: '{"refreshToken":"next"}' },
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', linkUserId: null },
		);

		expect(flushResponseCacheAfterCommit).not.toHaveBeenCalled();
	});

	test('keeps the role of an account another provider created', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'known-user',
			kind: 'github',
			value: 'ada-sub',
		} as any);

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'known-user',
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
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: { role: 'mapped-role', first_name: 'Ada' },
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'login', linkUserId: null },
		);

		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([
			['known-user', { first_name: 'Ada' }],
		]);

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-2',
			{ email: null, user_info: null, scope: null },
		]]);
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
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', linkUserId: null },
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

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'bob',
		} as any);

		knexTracker.on.select('directus_user_identities')
			.response({ id: 'identity-1' });

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[openid:google]',
				provider: 'google',
				identifier: 'bob-sub',
				email: undefined,
				emailUnverified: false,
				userInfo: null,
				authTime: 1_764_460_790,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', linkUserId: 'ada' },
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([
			['[openid:google] The identity is not one of the account "ada"'],
		]);
	});

	test('refuses a provider login older than REAUTHENTICATION_TTL', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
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
				emailUnverified: false,
				userInfo: null,
				authTime: 1_764_460_499,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', linkUserId: 'ada' },
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([
			[
				'[openid:google] The provider\'s login at auth_time 1764460499 is'
				+ ' older than REAUTHENTICATION_TTL',
			],
		]);
	});

	test('proves the account with a login within REAUTHENTICATION_TTL', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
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
				emailUnverified: false,
				userInfo: null,
				authTime: 1_764_460_500,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', linkUserId: 'ada' },
		)).resolves.toStrictEqual({ id: 'identity-1', user: 'ada' });

		expect(mockedDeps.logger.warn).not.toHaveBeenCalled();
	});

	test('trusts prompt=login when the provider sends no auth_time', async () => {
		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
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
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'reauthenticate', linkUserId: 'ada' },
		)).resolves.toStrictEqual({ id: 'identity-1', user: 'ada' });

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([
			['[OAuth2] No auth_time: the fresh login is not checked'],
		]);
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
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', linkUserId: null },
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
					emailUnverified: false,
					userInfo: null,
					scope: null,
					updatePayload: {},
					createPayload: {},
					hookMeta: {},
					allowPublicRegistration: true,
				},
				{ purpose: 'link', linkUserId: 'session-user' },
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
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', linkUserId: 'session-user' },
		)).rejects.toStrictEqual(new RecordNotUniqueError({
			collection: 'directus_user_identities',
			field: 'value',
			value: null,
		}));

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
		expect(mockedDeps.updateIdentity).not.toHaveBeenCalled();
	});

	test('adds only its own identity to the session account', async () => {
		knexTracker.on.select('directus_users').response({ status: 'active' });

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);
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
				emailUnverified: false,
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
			{ purpose: 'link', linkUserId: 'session-user' },
		)).resolves.toStrictEqual({
			id: 'identity-2',
			user: 'session-user',
			kind: 'github',
			value: 'ada-sub',
		});

		expect(mockedDeps.createIdentity.mock.calls).toStrictEqual([[{
			user: 'session-user',
			kind: 'github',
			value: 'ada-sub',
			verified: true,
			primary: false,
			email: 'ada@example.com',
			auth_data: '{"refreshToken":"first"}',
			user_info: { sub: 'ada-sub' },
			scope: 'read:user',
		}]]);

		expect(mockedDeps.updateUser.mock.calls).toStrictEqual([
			['session-user', { first_name: 'Ada' }],
		]);

		expect(fetchIdentityById).toHaveBeenCalledWith(mockedKnex, 'identity-2');
	});

	test('links with no address its provider does not vouch (93 B\')', async () => {
		knexTracker.on.select('directus_users').response({ status: 'active' });

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);
		mockedDeps.createIdentity.mockResolvedValueOnce('identity-2');

		vi.mocked(fetchIdentityById).mockResolvedValueOnce({
			id: 'identity-2',
			user: 'session-user',
		} as any);

		await resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'eve-sub',
				email: 'ann@example.com',
				emailUnverified: true,
				userInfo: { sub: 'eve-sub' },
				scope: 'read:user',
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', linkUserId: 'session-user' },
		);

		expect(mockedDeps.createIdentity.mock.calls).toStrictEqual([[{
			user: 'session-user',
			kind: 'github',
			value: 'eve-sub',
			verified: true,
			primary: false,
			email: null,
			auth_data: null,
			user_info: { sub: 'eve-sub' },
			scope: 'read:user',
		}]]);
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
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: true,
			},
			{ purpose: 'link', linkUserId: 'session-user' },
		)).resolves.toStrictEqual({ id: 'identity-2', user: 'session-user' });

		expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([[
			'identity-2',
			{ email: null, user_info: null, scope: null },
		]]);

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
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { first_name: 'Ada' },
				hookMeta: {},
				allowPublicRegistration: false,
			},
			{ purpose: 'register', linkUserId: null },
		)).rejects.toStrictEqual(
			new ForbiddenError({ reason: 'Public registration is disabled' }),
		);

		expect(vi.mocked(readPublicRegistrationOrRefuse).mock.calls).toStrictEqual([[
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } },
			false,
		]]);

		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('refuses an unverified email', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				emailUnverified: true,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { first_name: 'Ada' },
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([[
			'[OAuth2] Unverified email can\'t create a user for provider "github"',
		]]);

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
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { email: 'eve@else.test' },
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
		)).rejects.toStrictEqual(new ForbiddenError({ reason: 'Invalid payload' }));

		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('registers an address the email filter accepts (point 2 A)', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: {
				email: { _ends_with: '@corp.test' },
			},
		});

		mockedDeps.createUser.mockResolvedValueOnce('ada');

		vi.mocked(fetchIdentityByKindValue)
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({ id: 'identity-1', user: 'ada' } as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@corp.test',
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { email: 'ada@corp.test' },
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
		)).resolves.toStrictEqual({ id: 'identity-1', user: 'ada' });
	});

	test('refuses an unproven address the filter wants verified (81 C)', async () => {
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
				emailUnverified: false,
				emailVerifiedClaim: 'false',
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { email: 'eve@corp.test' },
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
		)).rejects.toStrictEqual(new ForbiddenError({ reason: 'Invalid payload' }));

		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('refuses an email another account logs in with', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'other-user',
			kind: 'email',
			value: 'ada@example.com',
		} as any);

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { email: 'ada@example.com' },
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
		)).rejects.toStrictEqual(new InvalidProviderError());

		expect(vi.mocked(fetchIdentityByKindValue).mock.calls).toStrictEqual([
			[mockedKnex, 'email', 'ada@example.com'],
		]);

		expect(mockedDeps.logger.warn.mock.calls).toStrictEqual([[
			'[OAuth2] Failed to register user. Email held by another user'
			+ ' for provider "github"',
		]]);

		expect(mockedDeps.createUser).not.toHaveBeenCalled();
	});

	test('creates the account with only the provider identity', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: true,
			public_registration_email_filter: null,
		});

		vi.mocked(fetchIdentityByKindValue)
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({
				id: 'identity-1',
				user: 'new-user',
				kind: 'github',
				value: 'ada-sub',
			} as any);

		mockedDeps.createUser.mockResolvedValueOnce('new-user');

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: 'ada@example.com',
				emailUnverified: false,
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
			{ purpose: 'register', linkUserId: null },
		)).resolves.toStrictEqual({
			id: 'identity-1',
			user: 'new-user',
			kind: 'github',
			value: 'ada-sub',
		});

		expect(mockedDeps.createUser.mock.calls).toStrictEqual([[{
			first_name: 'Ada',
			role: 'public-role',
			identities: [{
				kind: 'github',
				value: 'ada-sub',
				verified: true,
				primary: true,
				email: 'ada@example.com',
				auth_data: '{"refreshToken":"first"}',
				user_info: { sub: 'ada-sub' },
				scope: 'read:user',
			}],
		}]]);

		expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
	});

	test('keeps the mapped role over the public registration role', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'new-user',
		} as any);

		mockedDeps.createUser.mockResolvedValueOnce('new-user');

		await resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: { role: 'mapped-role' },
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
		);

		expect(mockedDeps.createUser.mock.calls).toStrictEqual([[{
			role: 'mapped-role',
			identities: [{
				kind: 'github',
				value: 'ada-sub',
				verified: true,
				primary: true,
				email: null,
				auth_data: null,
				user_info: null,
				scope: null,
			}],
		}]]);
	});

	test('refuses an identity another account took first', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: null,
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		mockedDeps.createUser.mockRejectedValueOnce(new RecordNotUniqueError({
			collection: 'directus_user_identities',
			field: 'value',
			value: 'ada-sub',
		}));

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
		)).rejects.toStrictEqual(new InvalidProviderError());
	});

	test('creates with what the auth.create hook returns', async () => {
		vi.mocked(readPublicRegistrationOrRefuse).mockResolvedValueOnce({
			public_registration_role: 'public-role',
			public_registration_verify_email: false,
			public_registration_email_filter: null,
		});

		vi.mocked(emitter.emitFilter).mockResolvedValueOnce({
			external_identifier: 'cn=john,ou=users,dc=example',
			status: 'draft',
		});

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
			id: 'identity-1',
			user: 'new-user',
			kind: 'ldap',
			value: 'cn=john,ou=users,dc=example',
		} as any);

		mockedDeps.createUser.mockResolvedValueOnce('new-user');

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[LDAP]',
				provider: 'ldap',
				identifier: 'cn=jdoe,ou=users,dc=example',
				email: undefined,
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {
					provider: 'ldap',
					first_name: 'John',
					external_identifier: 'cn=jdoe,ou=users,dc=example',
				},
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
		)).resolves.toStrictEqual({
			id: 'identity-1',
			user: 'new-user',
			kind: 'ldap',
			value: 'cn=john,ou=users,dc=example',
		});

		expect(mockedDeps.createUser.mock.calls).toStrictEqual([[{
			status: 'draft',
			identities: [{
				kind: 'ldap',
				value: 'cn=john,ou=users,dc=example',
				verified: true,
				primary: true,
				email: null,
				auth_data: null,
				user_info: null,
				scope: null,
			}],
		}]]);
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
				logPrefix: '[LDAP]',
				provider: 'ldap',
				identifier: 'cn=jdoe,ou=users,dc=example',
				email: undefined,
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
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

		vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);
		mockedDeps.createUser.mockResolvedValueOnce('new-user');

		await expect(resolveSsoIdentity(
			{ knex: mockedKnex, schema: { collections: {}, relations: [] } } as any,
			{
				logPrefix: '[OAuth2]',
				provider: 'github',
				identifier: 'ada-sub',
				email: undefined,
				emailUnverified: false,
				userInfo: null,
				scope: null,
				updatePayload: {},
				createPayload: {},
				hookMeta: {},
				allowPublicRegistration: undefined,
			},
			{ purpose: 'register', linkUserId: null },
		)).rejects.toStrictEqual(
			new Error('The user "new-user" was created without its identity'),
		);
	});
});
