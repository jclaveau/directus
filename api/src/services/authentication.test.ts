import { SchemaBuilder } from '@directus/schema-builder';
import { oneLine } from '@directus/utils';
import knex from 'knex';
import {
	ErrorCode,
	HitRateLimitError,
	InvalidCredentialsError,
	InvalidOtpError,
	createError,
} from '@directus/errors';
import { MockClient, createTracker, type Tracker } from 'knex-mock-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
	return {
		scoped: true,
		purgeForMutatedRows: vi.fn(),
		provider: {
			identityKind: 'email',
			getLoginAccount: vi.fn(async (): Promise<{
				userId: string;
				identity: object | null;
			}> => ({ userId: 'u-1', identity: null })),
			login: vi.fn(async () => {
				throw new Error('wrong password');
			}),
			refresh: vi.fn(),
			logout: vi.fn(),
		},
		loginAttempts: 1 as number | null,
		providerNames: [] as string[],
		providerNameByKind: { email: 'email' } as Record<string, string>,
		foundProviders: {} as Record<string, object>,
		passwordMatches: false,
		spendAttempt: vi.fn(async (..._spendArgs: unknown[]): Promise<void> => {}),
		resetAttempts: vi.fn(async (..._resetArgs: unknown[]): Promise<void> => {}),
		holdsSecondFactor: vi.fn(async (): Promise<boolean> => false),
		verifyOTP: vi.fn(async (): Promise<boolean> => false),
	};
});

vi.mock('node:crypto', async (importOriginal) => {
	return {
		...await importOriginal<typeof import('node:crypto')>(),
		randomUUID: () => '6a6a6a6a-0000-4000-8000-000000000001',
	};
});

vi.mock('argon2', () => {
	return {
		default: { verify: async () => state.passwordMatches },
	};
});

vi.mock('../permissions/lib/fetch-roles-tree.js', () => {
	return { fetchRolesTree: async () => ['role-1'] };
});

vi.mock(
	'../permissions/modules/fetch-global-access/fetch-global-access.js',
	() => {
		return { fetchGlobalAccess: async () => ({ app: true, admin: false }) };
	},
);

vi.mock('../database/index.js', () => {
	return {
		default: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('postgres'),
	};
});

vi.mock('../auth.js', () => {
	return {
		getAuthProvider: (providerName: string) => {
			state.providerNames.push(providerName);

			return state.provider;
		},
		findAuthProvider: (providerName: string) => {
			state.providerNames.push(providerName);

			return state.foundProviders[providerName];
		},
		findProviderNameByKind: (identityKind: string) => {
			return state.providerNameByKind[identityKind];
		},
	};
});

vi.mock('../rate-limiter.js', () => {
	// A spent budget: the consume that suspends the user.
	class RateLimiterRes {
		remainingPoints = 0;
	}

	return {
		createRateLimiter: () => {
			return {
				set: vi.fn(),
				consume: async () => {
					throw new RateLimiterRes();
				},
			};
		},
		RateLimiterRes,
	};
});

vi.mock('../auth/utils/account-attempts-limiter.js', () => {
	return {
		spendAccountAttempt: state.spendAttempt,
		resetAccountAttempts: state.resetAttempts,
	};
});

vi.mock('./tfa.js', async (importOriginal) => {
	return {
		...(await importOriginal<object>()),
		holdsSecondFactor: state.holdsSecondFactor,
		TFAService: vi.fn(function () {
			return { verifyOTP: state.verifyOTP };
		}),
	};
});

vi.mock('./settings.js', () => {
	return {
		SettingsService: vi.fn(function () {
			return {
				readSingleton: async () => ({ auth_login_attempts: state.loginAttempts }),
			};
		}),
	};
});

vi.mock('../utils/stall.js', () => {
	return { stall: async () => {} };
});

vi.mock('../extensions/lib/scoped-cache-handle.js', () => {
	return {
		createScopedCacheExtensionHandle: () => {
			return { purgeForMutatedRows: state.purgeForMutatedRows };
		},
	};
});

vi.mock('../scoped-cache/index.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../scoped-cache/index.js')>();

	return { ...actual, scopedCachePurgeEnabled: () => state.scoped };
});

const { AuthenticationService } = await import('./authentication.js');
const { ItemsService } = await import('./items.js');

const schema = new SchemaBuilder()
	.collection('directus_users', (c) => {
		c.field('id')
			.uuid()
			.primary();
	})
	.build();

describe('a login or a refresh touching last_access', () => {
	const db = knex.default({ client: MockClient });
	let tracker: Tracker;

	beforeEach(() => {
		tracker = createTracker(db);
		tracker.on.update('directus_users').response(1);
	});

	afterEach(() => {
		tracker.reset();
		vi.clearAllMocks();
	});

	it(oneLine`
		writes the stamp raw and purges the user's slices, since no hook heard the
		write
	`, async () => {
		state.scoped = true;
		const service = new AuthenticationService({ knex: db, schema });

		await (service as any).touchLastAccess('u-1');

		expect(tracker.history.update).toHaveLength(1);
		expect(tracker.history.update[0]!.bindings.at(-1)).toBe('u-1');

		expect(state.purgeForMutatedRows)
			.toHaveBeenCalledWith('directus_users', [{ id: 'u-1' }]);
	});

	it('leaves the cache alone in full mode, as upstream does', async () => {
		state.scoped = false;
		const service = new AuthenticationService({ knex: db, schema });

		await (service as any).touchLastAccess('u-1');

		expect(tracker.history.update).toHaveLength(1);
		expect(state.purgeForMutatedRows).not.toHaveBeenCalled();
	});
});

describe('a login spending the last attempt', () => {
	const db = knex.default({ client: MockClient });
	let tracker: Tracker;

	beforeEach(() => {
		tracker = createTracker(db);

		tracker.on.select('directus_users').response([
			{
				id: 'u-1',
				status: 'active',
				tfa_secret: null,
			},
		]);
	});

	afterEach(() => {
		tracker.reset();
		vi.restoreAllMocks();
	});

	it(oneLine`
		suspends the user through ItemsService, so the purge sees the row before and
		after the write, with no hook as upstream's raw write had none
	`, async () => {
		const suspendCalls: unknown[] = [];

		vi.spyOn(ItemsService.prototype, 'updateOne')
			.mockImplementation(async function (
				this: InstanceType<typeof ItemsService>,
				key,
				data,
				opts,
			) {
				suspendCalls.push([
					this.collection,
					this.accountability,
					key,
					data,
					opts,
				]);

				return key;
			});

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.login('email', { password: 'nope' }))
			.rejects.toEqual(new Error('wrong password'));

		expect(suspendCalls).toEqual([
			[
				'directus_users',
				null,
				'u-1',
				{ status: 'suspended' },
				{ emitEvents: false },
			],
		]);
	});
});

describe('a login whose account is gone', () => {
	const db = knex.default({ client: MockClient });
	let tracker: Tracker;

	beforeEach(() => {
		tracker = createTracker(db);
		tracker.on.select('directus_users').response(undefined);
		state.provider.getLoginAccount.mockClear();
	});

	afterEach(() => {
		tracker.reset();
	});

	it('refuses the credentials', async () => {
		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.login('email', { password: 'nope' }))
			.rejects.toStrictEqual(new InvalidCredentialsError());
	});

	it('asks the provider for a login account by default', async () => {
		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.login('email', { password: 'nope' }))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(state.provider.getLoginAccount.mock.calls).toStrictEqual([[
			{ password: 'nope' },
			{ purpose: 'login', accountUserId: null, ip: null },
		]]);
	});

	it('asks the provider for a register account, never a link', async () => {
		const service = new AuthenticationService({
			knex: db,
			schema,
			accountability: { ip: '203.0.113.7' } as any,
		});

		await expect(service.login(
			'email',
			{ password: 'nope' },
			{ purpose: 'register' },
		)).rejects.toStrictEqual(new InvalidCredentialsError());

		expect(state.provider.getLoginAccount.mock.calls).toStrictEqual([[
			{ password: 'nope' },
			{ purpose: 'register', accountUserId: null, ip: '203.0.113.7' },
		]]);
	});
});

describe('a login opening its session', () => {
	const db = knex.default({ client: MockClient });
	let tracker: Tracker;

	beforeEach(() => {
		tracker = createTracker(db);

		tracker.on.select('directus_users').response({
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: null,
			status: 'active',
			role: 'role-1',
			tfa_secret: null,
		});

		tracker.on.insert('directus_sessions').response([1]);
		tracker.on.delete('directus_sessions').response(1);
		tracker.on.update('directus_users').response(1);
		state.scoped = false;
		state.loginAttempts = null;
		state.provider.login.mockClear();
	});

	afterEach(() => {
		tracker.reset();
		state.loginAttempts = 1;
		state.provider.identityKind = 'email';
	});

	it('names no identity for a password login', async () => {
		state.provider.login.mockResolvedValueOnce(undefined as never);
		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.login('email', { password: 'secret' }))
			.resolves.toMatchObject({ id: 'u-1' });

		expect(state.provider.login.mock.calls).toStrictEqual([[
			{
				id: 'u-1',
				first_name: 'Ada',
				last_name: 'Lovelace',
				password: null,
				status: 'active',
				role: 'role-1',
				tfa_secret: null,
				identity: null,
			},
			{ password: 'secret' },
		]]);

		expect(tracker.history.insert).toMatchObject([{
			// 6 A: a login opens the login its refreshed sessions keep
			sql: oneLine`
				insert into "directus_sessions" ("expires", "identity", "ip",
				"login_id", "origin", "token", "user", "user_agent") values (?, ?,
				DEFAULT, ?, DEFAULT, ?, ?, DEFAULT)
			`,
			bindings: [
				expect.any(Date),
				null,
				'6a6a6a6a-0000-4000-8000-000000000001',
				expect.any(String),
				'u-1',
			],
		}]);
	});

	it('names the identity an SSO login came through', async () => {
		state.provider.identityKind = 'github';

		state.provider.getLoginAccount.mockResolvedValueOnce({
			userId: 'u-1',
			identity: { id: 'identity-7', kind: 'github', value: '4242' },
		});

		state.provider.login.mockResolvedValueOnce(undefined as never);
		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.login('github', { code: 'code-1' }))
			.resolves.toMatchObject({ id: 'u-1' });

		expect(tracker.history.insert).toMatchObject([{
			bindings: [
				expect.any(Date),
				'identity-7',
				'6a6a6a6a-0000-4000-8000-000000000001',
				expect.any(String),
				'u-1',
			],
		}]);
	});

	it('refuses an identity of another provider', async () => {
		state.provider.identityKind = 'github';

		state.provider.getLoginAccount.mockResolvedValueOnce({
			userId: 'u-1',
			identity: { id: 'identity-8', kind: 'google', value: '4242' },
		});

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.login('github', { code: 'code-1' }))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(state.provider.login).not.toHaveBeenCalled();
		expect(tracker.history.insert).toStrictEqual([]);
	});

	it('refuses a mail-link identity, which logs in to nothing', async () => {
		state.provider.identityKind = 'mail-link';

		state.provider.getLoginAccount.mockResolvedValueOnce({
			userId: 'u-1',
			identity: {
				id: 'identity-9',
				kind: 'mail-link',
				value: 'ada@example.com',
			},
		});

		state.provider.login.mockResolvedValueOnce(undefined as never);
		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.login('mail-link', { code: 'code-1' }))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(state.provider.login).not.toHaveBeenCalled();
		expect(tracker.history.insert).toStrictEqual([]);
	});

	it('throws the refusal of the provider finding no account', async () => {
		state.provider.getLoginAccount
			.mockRejectedValueOnce(new InvalidCredentialsError());

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.login('email', { password: 'secret' }))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(tracker.history.select).toStrictEqual([]);
	});
});

describe('a refresh calling the provider of the session identity', () => {
	const db = knex.default({ client: MockClient });
	let tracker: Tracker;

	beforeEach(() => {
		tracker = createTracker(db);
		tracker.on.update('directus_sessions').response(1);
		tracker.on.delete('directus_sessions').response(1);
		tracker.on.update('directus_users').response(1);
		state.scoped = false;
		state.providerNames = [];
		state.provider.refresh.mockClear();
	});

	afterEach(() => {
		tracker.reset();
	});

	it('refreshes through the identity provider with the identity', async () => {
		tracker.on.select('directus_sessions').response({
			session_expires: null,
			session_next_token: null,
			user_id: 'u-1',
			user_first_name: 'Ada',
			user_last_name: 'Lovelace',
			user_password: null,
			user_status: 'active',
			user_role: 'role-1',
			identity_id: 'identity-7',
			identity_kind: 'github',
			identity_value: '4242',
			identity_date_created: '2026-11-29T10:00:00.000Z',
			identity_email: 'email-ada',
			identity_auth_data: '{"refreshToken":"refresh-1"}',
			identity_user_info: { login: 'ada' },
			identity_scope: 'read:user',
			share_id: null,
			share_start: null,
			share_end: null,
		});

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.refresh('refresh-token'))
			.resolves.toMatchObject({ id: 'u-1' });

		expect(state.providerNames).toStrictEqual(['github']);

		expect(state.provider.refresh.mock.calls).toStrictEqual([[{
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: null,
			status: 'active',
			identity: {
				id: 'identity-7',
				user: 'u-1',
				kind: 'github',
				value: '4242',
				date_created: '2026-11-29T10:00:00.000Z',
				email: 'email-ada',
				user_verified: null,
				auth_data: '{"refreshToken":"refresh-1"}',
				user_info: { login: 'ada' },
				scope: 'read:user',
			},
			role: 'role-1',
			app_access: true,
			admin_access: false,
		}]]);
	});

	it(oneLine`
		refreshes a session with no identity through the password provider that
		opened it
	`, async () => {
		tracker.on.select('directus_sessions').response({
			session_expires: null,
			session_next_token: null,
			user_id: 'u-1',
			user_first_name: 'Ada',
			user_last_name: 'Lovelace',
			user_password: 'hashed-password',
			user_status: 'active',
			user_role: 'role-1',
			identity_id: null,
			identity_kind: null,
			identity_value: null,
			identity_date_created: null,
			identity_email: null,
			identity_auth_data: null,
			identity_user_info: null,
			identity_scope: null,
			share_id: null,
			share_start: null,
			share_end: null,
		});

		const service = new AuthenticationService({ knex: db, schema });

		await service.refresh('refresh-token');

		expect(state.providerNames).toStrictEqual(['email']);

		expect(state.provider.refresh.mock.calls).toStrictEqual([[{
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: 'hashed-password',
			status: 'active',
			identity: null,
			role: 'role-1',
			app_access: true,
			admin_access: false,
		}]]);
	});

	it(oneLine`
		copies the session's last reauthentication onto the rotated session
		(156 A)
	`, async () => {
		tracker.on.select('directus_sessions').response({
			session_expires: null,
			session_next_token: null,
			session_last_reauthentication: '2026-12-08T10:00:00.000Z',
			user_id: 'u-1',
			user_status: 'active',
			user_role: 'role-1',
			identity_id: null,
			identity_kind: null,
			share_id: null,
			share_start: null,
			share_end: null,
		});

		tracker.on.update('directus_sessions').response([{ next_token: 'n' }]);
		tracker.on.insert('directus_sessions').response([1]);

		await new AuthenticationService({ knex: db, schema })
			.refresh('refresh-token', { session: true });

		expect(tracker.history.insert).toMatchObject([
			{
				sql: expect.stringContaining('"last_reauthentication"'),
				bindings: expect.arrayContaining(['2026-12-08T10:00:00.000Z']),
			},
		]);
	});

	it(oneLine`
		carries the session's login onto the rotated session (6 A)
	`, async () => {
		tracker.on.select('directus_sessions').response({
			session_expires: null,
			session_next_token: null,
			session_last_reauthentication: null,
			session_login_id: 'ada-login',
			user_id: 'u-1',
			user_status: 'active',
			user_role: 'role-1',
			identity_id: null,
			identity_kind: null,
			share_id: null,
			share_start: null,
			share_end: null,
		});

		tracker.on.update('directus_sessions').response([{ next_token: 'n' }]);
		tracker.on.insert('directus_sessions').response([1]);

		await new AuthenticationService({ knex: db, schema })
			.refresh('refresh-token', { session: true });

		expect(tracker.history.select[0]!.sql)
			.toContain('"s"."login_id" as "session_login_id"');

		expect(tracker.history.insert).toMatchObject([
			{
				sql: expect.stringContaining('"login_id"'),
				bindings: expect.arrayContaining(['ada-login']),
			},
		]);
	});

	it('refreshes a share session without any provider', async () => {
		tracker.on.select('directus_sessions').response({
			session_expires: null,
			session_next_token: null,
			user_id: null,
			user_role: null,
			identity_id: null,
			identity_kind: null,
			share_id: 'share-1',
			share_start: null,
			share_end: null,
		});

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.refresh('refresh-token'))
			.resolves.toMatchObject({ id: null });

		expect(state.providerNames).toStrictEqual([]);
		expect(state.provider.refresh).not.toHaveBeenCalled();
	});
});

describe('a logout calling the provider of the session identity', () => {
	const db = knex.default({ client: MockClient });
	let tracker: Tracker;

	beforeEach(() => {
		tracker = createTracker(db);
		tracker.on.delete('directus_sessions').response(1);
		state.providerNames = [];
		state.foundProviders = { email: state.provider, github: state.provider };
		state.provider.logout.mockClear();
	});

	afterEach(() => {
		tracker.reset();
	});

	it('logs out through the identity provider with the identity', async () => {
		tracker.on.select('directus_sessions').response({
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: null,
			status: 'active',
			role: 'role-1',
			identity_id: 'identity-7',
		});

		tracker.on.select('directus_user_identities').response({
			id: 'identity-7',
			user: 'u-1',
			kind: 'github',
			value: '4242',
		});

		const service = new AuthenticationService({ knex: db, schema });

		await service.logout('refresh-token');

		expect(state.providerNames).toStrictEqual(['github']);

		expect(state.provider.logout.mock.calls).toStrictEqual([[{
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: null,
			status: 'active',
			role: 'role-1',
			identity: {
				id: 'identity-7',
				user: 'u-1',
				kind: 'github',
				value: '4242',
			},
		}]]);

		expect(tracker.history.delete[0]!.bindings)
			.toStrictEqual(['refresh-token']);
	});

	it('logs a password session out through the password provider', async () => {
		tracker.on.select('directus_sessions').response({
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: 'hashed-password',
			status: 'active',
			role: 'role-1',
			identity_id: null,
		});

		const service = new AuthenticationService({ knex: db, schema });

		await service.logout('refresh-token');

		expect(tracker.history.select).toHaveLength(1);
		expect(state.providerNames).toStrictEqual(['email']);

		expect(state.provider.logout.mock.calls).toStrictEqual([[{
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: 'hashed-password',
			status: 'active',
			role: 'role-1',
			identity: null,
		}]]);

		expect(tracker.history.delete[0]!.bindings)
			.toStrictEqual(['refresh-token']);
	});

	it('logs a session whose identity is gone out as a password one', async () => {
		tracker.on.select('directus_sessions').response({
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: null,
			status: 'active',
			role: 'role-1',
			identity_id: 'identity-gone',
		});

		tracker.on.select('directus_user_identities').response(undefined);

		const service = new AuthenticationService({ knex: db, schema });

		await service.logout('refresh-token');

		expect(state.providerNames).toStrictEqual(['email']);

		expect(state.provider.logout.mock.calls).toStrictEqual([[{
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: null,
			status: 'active',
			role: 'role-1',
			identity: null,
		}]]);

		expect(tracker.history.delete[0]!.bindings)
			.toStrictEqual(['refresh-token']);
	});

	it(oneLine`
		deletes the session, calling no provider, when no listed provider logs in
		with its identity
	`, async () => {
		state.foundProviders = {};

		tracker.on.select('directus_sessions').response({
			id: 'u-1',
			first_name: 'Ada',
			last_name: 'Lovelace',
			password: null,
			status: 'active',
			role: 'role-1',
			identity_id: 'identity-1',
		});

		tracker.on.select('directus_user_identities').response({
			id: 'identity-1',
			user: 'u-1',
			kind: 'github',
			value: '4242',
		});

		const service = new AuthenticationService({ knex: db, schema });

		await service.logout('refresh-token');

		expect(state.providerNames).toStrictEqual(['github']);
		expect(state.provider.logout).not.toHaveBeenCalled();

		expect(tracker.history.delete[0]!.bindings)
			.toStrictEqual(['refresh-token']);
	});
});

describe('a password check of an account', () => {
	const db = knex.default({ client: MockClient });
	let tracker: Tracker;

	beforeEach(() => {
		tracker = createTracker(db);
		state.passwordMatches = false;
		state.foundProviders = {};
		state.spendAttempt.mockClear();
		state.resetAttempts.mockClear();
	});

	afterEach(() => {
		tracker.reset();
	});

	it('refuses an account no row holds', async () => {
		tracker.on.select('directus_users').response(undefined);
		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.verifyPassword('u-gone', 'secret'))
			.rejects.toStrictEqual(new InvalidCredentialsError());
	});

	it('passes the password the account holds', async () => {
		state.passwordMatches = true;

		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: 'hashed-password',
		});

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.verifyPassword('u-1', 'secret'))
			.resolves.toBeUndefined();

		expect(tracker.history.select).toHaveLength(1);
	});

	it('spends an attempt first, a right password resets them (323 A)', async () => {
		state.passwordMatches = true;

		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: 'hashed-password',
		});

		await new AuthenticationService({ knex: db, schema })
			.verifyPassword('u-1', 'secret');

		expect(state.spendAttempt.mock.calls).toStrictEqual([
			[{ knex: db, schema }, 'password-check', 'u-1'],
		]);

		expect(state.resetAttempts.mock.calls).toStrictEqual([
			['password-check', 'u-1'],
		]);
	});

	it('gives no attempt back to an account with TFA (461 A)', async () => {
		state.passwordMatches = true;
		state.holdsSecondFactor.mockResolvedValueOnce(true);

		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: 'hashed-password',
		});

		await new AuthenticationService({ knex: db, schema })
			.verifyPassword('u-1', 'secret');

		expect(state.resetAttempts.mock.calls).toStrictEqual([]);
	});

	it('keeps the attempt a wrong password spent (323 A)', async () => {
		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: 'hashed-password',
		});

		await expect(new AuthenticationService({ knex: db, schema })
			.verifyPassword('u-1', 'wrong'))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(state.spendAttempt.mock.calls).toStrictEqual([
			[{ knex: db, schema }, 'password-check', 'u-1'],
		]);

		expect(state.resetAttempts.mock.calls).toStrictEqual([]);
	});

	it('refuses the right password past the attempts (323 A)', async () => {
		state.passwordMatches = true;

		const spentAttempts = new HitRateLimitError({
			limit: 2,
			reset: new Date(1_764_460_860_000),
		});

		state.spendAttempt.mockRejectedValueOnce(spentAttempts);

		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: 'hashed-password',
		});

		await expect(new AuthenticationService({ knex: db, schema })
			.verifyPassword('u-1', 'secret'))
			.rejects.toBe(spentAttempts);

		expect(state.resetAttempts.mock.calls).toStrictEqual([]);
	});

	it('resets the attempts once a provider passes the password (323 A)', async () => {
		state.foundProviders = { ldap: { verify: async () => undefined } };

		tracker.on.select('directus_users').response({ id: 'u-1', password: null });

		tracker.on.select('directus_user_identities').response([
			{ id: 'identity-2', user: 'u-1', kind: 'ldap', value: 'cn=ada' },
		]);

		await new AuthenticationService({ knex: db, schema })
			.verifyPassword('u-1', 'secret');

		expect(state.resetAttempts.mock.calls).toStrictEqual([
			['password-check', 'u-1'],
		]);
	});

	it('refuses a password the account does not hold', async () => {
		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: 'hashed-password',
		});

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.verifyPassword('u-1', 'wrong'))
			.rejects.toStrictEqual(new InvalidCredentialsError());
	});

	it(oneLine`
		asks each SSO identity's provider in turn, skipping one no longer
		configured and one refusing the password
	`, async () => {
		const ldapVerify = vi.fn(async () => {
			throw new InvalidCredentialsError();
		});

		const corporateVerify = vi.fn(async () => undefined);

		state.foundProviders = {
			ldap: { verify: ldapVerify },
			corporate: { verify: corporateVerify },
		};

		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: null,
		});

		tracker.on.select('directus_user_identities').response([
			{ id: 'identity-1', user: 'u-1', kind: 'gone-provider', value: 'x' },
			{ id: 'identity-2', user: 'u-1', kind: 'ldap', value: 'cn=ada' },
			{ id: 'identity-3', user: 'u-1', kind: 'corporate', value: 'ada' },
		]);

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.verifyPassword('u-1', 'secret'))
			.resolves.toBeUndefined();

		expect(ldapVerify.mock.calls).toStrictEqual([[
			{
				id: 'u-1',
				password: null,
				identity: {
					id: 'identity-2',
					user: 'u-1',
					kind: 'ldap',
					value: 'cn=ada',
				},
			},
			'secret',
		]]);

		expect(corporateVerify.mock.calls).toStrictEqual([[
			{
				id: 'u-1',
				password: null,
				identity: {
					id: 'identity-3',
					user: 'u-1',
					kind: 'corporate',
					value: 'ada',
				},
			},
			'secret',
		]]);

		expect(tracker.history.select[1]).toMatchObject({
			sql: oneLine`
				select * from "directus_user_identities" where "user" = ?
				order by "id" asc
			`,
			bindings: ['u-1'],
		});
	});

	it(oneLine`
		asks the next SSO identity's provider after a refusal thrown by a
		bundle's own copy of @directus/errors
	`, async () => {
		// A protocol bundle builds @directus/errors into itself: its refusal is
		// an instance of another class than the one the api imports.
		const BundledInvalidCredentialsError = createError(
			ErrorCode.InvalidCredentials,
			'Invalid user credentials.',
			401,
		);

		const corporateVerify = vi.fn(async () => undefined);

		state.foundProviders = {
			ldap: {
				verify: async () => {
					throw new BundledInvalidCredentialsError();
				},
			},
			corporate: { verify: corporateVerify },
		};

		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: null,
		});

		tracker.on.select('directus_user_identities').response([
			{ id: 'identity-2', user: 'u-1', kind: 'ldap', value: 'cn=ada' },
			{ id: 'identity-3', user: 'u-1', kind: 'corporate', value: 'ada' },
		]);

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.verifyPassword('u-1', 'secret'))
			.resolves.toBeUndefined();

		expect(corporateVerify).toHaveBeenCalledOnce();
	});

	it('rethrows a provider failure that is not a refusal', async () => {
		const ldapOutage = new Error('LDAP server unreachable');

		state.foundProviders = {
			ldap: {
				verify: async () => {
					throw ldapOutage;
				},
			},
		};

		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: null,
		});

		tracker.on.select('directus_user_identities').response([
			{ id: 'identity-2', user: 'u-1', kind: 'ldap', value: 'cn=ada' },
		]);

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.verifyPassword('u-1', 'secret'))
			.rejects.toBe(ldapOutage);
	});

	it('refuses when no SSO identity provider passes the password', async () => {
		state.foundProviders = {
			ldap: {
				verify: async () => {
					throw new InvalidCredentialsError();
				},
			},
		};

		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: null,
		});

		tracker.on.select('directus_user_identities').response([
			{ id: 'identity-2', user: 'u-1', kind: 'ldap', value: 'cn=ada' },
		]);

		const service = new AuthenticationService({ knex: db, schema });

		await expect(service.verifyPassword('u-1', 'secret'))
			.rejects.toStrictEqual(new InvalidCredentialsError());
	});
});

describe('a password and OTP check of an account (453 A)', () => {
	const db = knex.default({ client: MockClient });
	let tracker: Tracker;

	beforeEach(() => {
		tracker = createTracker(db);
		state.passwordMatches = true;
		state.holdsSecondFactor.mockReset();
		state.verifyOTP.mockReset();
		state.resetAttempts.mockClear();

		tracker.on.select('directus_users').response({
			id: 'u-1',
			password: 'hashed-password',
		});
	});

	afterEach(() => {
		tracker.reset();
	});

	it('passes the password of an account without TFA', async () => {
		state.holdsSecondFactor.mockResolvedValueOnce(false);

		await expect(new AuthenticationService({ knex: db, schema })
			.verifyPasswordAndOtp('u-1', 'secret', undefined))
			.resolves.toBeUndefined();

		expect(state.holdsSecondFactor.mock.calls).toStrictEqual([[db, 'u-1']]);
		expect(state.verifyOTP).not.toHaveBeenCalled();
	});

	it('refuses the password alone of an account with TFA', async () => {
		state.holdsSecondFactor.mockResolvedValueOnce(true);

		await expect(new AuthenticationService({ knex: db, schema })
			.verifyPasswordAndOtp('u-1', 'secret', undefined))
			.rejects.toStrictEqual(new InvalidOtpError());

		expect(state.verifyOTP).not.toHaveBeenCalled();
	});

	it('refuses a wrong OTP of an account with TFA', async () => {
		state.holdsSecondFactor.mockResolvedValueOnce(true);
		state.verifyOTP.mockResolvedValueOnce(false);

		await expect(new AuthenticationService({ knex: db, schema })
			.verifyPasswordAndOtp('u-1', 'secret', '000000'))
			.rejects.toStrictEqual(new InvalidOtpError());

		expect(state.verifyOTP.mock.calls).toStrictEqual([['u-1', '000000']]);
	});

	it('passes the right OTP of an account with TFA', async () => {
		state.holdsSecondFactor.mockResolvedValueOnce(true);
		state.verifyOTP.mockResolvedValueOnce(true);

		await expect(new AuthenticationService({ knex: db, schema })
			.verifyPasswordAndOtp('u-1', 'secret', '123456'))
			.resolves.toBeUndefined();

		expect(state.verifyOTP.mock.calls).toStrictEqual([['u-1', '123456']]);
	});

	it('checks no OTP after a wrong password', async () => {
		state.passwordMatches = false;

		await expect(new AuthenticationService({ knex: db, schema })
			.verifyPasswordAndOtp('u-1', 'wrong', '123456'))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(state.holdsSecondFactor).not.toHaveBeenCalled();
	});

	it('gives no attempt back on a wrong OTP (461 A)', async () => {
		state.holdsSecondFactor.mockResolvedValueOnce(true);
		state.verifyOTP.mockResolvedValueOnce(false);

		await expect(new AuthenticationService({ knex: db, schema })
			.verifyPasswordAndOtp('u-1', 'secret', '000000'))
			.rejects.toStrictEqual(new InvalidOtpError());

		expect(state.resetAttempts).not.toHaveBeenCalled();
	});

	it('gives the attempts back once the OTP passed too (461 A)', async () => {
		state.holdsSecondFactor.mockResolvedValueOnce(true);
		state.verifyOTP.mockResolvedValueOnce(true);

		await new AuthenticationService({ knex: db, schema })
			.verifyPasswordAndOtp('u-1', 'secret', '123456');

		expect(state.resetAttempts.mock.calls).toStrictEqual([
			['password-check', 'u-1'],
		]);
	});
});
