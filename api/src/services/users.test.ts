import { useEnv } from '@directus/env';
import {
	ForbiddenError,
	HitRateLimitError,
	InvalidPayloadError,
	ReauthenticationRequiredError,
	RecordNotUniqueError,
	ServiceUnavailableError,
} from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability, MutationOptions } from '@directus/types';
import { UserIntegrityCheckFlag } from '@directus/types';
import { oneLine } from '@directus/utils';
import {
	FailedValidationError,
	joiValidationErrorItemToErrorExtensions,
} from '@directus/validation';
import jwt from 'jsonwebtoken';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { resolveMx } from 'node:dns/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { clearSystemCache } from '../cache.js';
import { validateRemainingAdminUsers } from '../permissions/modules/validate-remaining-admin/validate-remaining-admin-users.js';
import {
	processPayload,
} from '../permissions/modules/process-payload/process-payload.js';
import { getDatabaseClient } from '../database/index.js';
import emitter from '../emitter.js';
import { useLogger } from '../logger/index.js';
import { verifyJWT } from '../utils/jwt.js';
import { requestStore } from '../utils/request-store.js';
import { transaction } from '../utils/transaction.js';
import { withMeta } from '../utils/read-meta.js';
import { stall } from '../utils/stall.js';
import {
	spendAccountAttempt,
} from '../auth/utils/account-attempts-limiter.js';
import { AddressOnOtherAccountError } from '../auth/utils/address-errors.js';
import { writeProvenAddress } from './proven-addresses.js';
import {
	ItemsService,
	MailService,
	UserEmailsService,
	UsersService,
} from './index.js';
import { SettingsService } from './settings.js';
import {
	readAddressRegistrationOrRefuse,
	readPublicRegistrationOrRefuse,
} from './users.js';

vi.mock('node:dns/promises', () => {
	return {
		resolveMx: vi.fn().mockResolvedValue([
			{ exchange: 'mx.example.com', priority: 10 },
		]),
	};
});

vi.mock('../../src/database/index', () => ({
	default: vi.fn(),
	getDatabaseForAccountability: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

vi.mock('./mail', () => {
	const MailService = vi.fn();
	MailService.prototype.send = vi.fn().mockImplementation(() => Promise.resolve());

	return { MailService };
});

vi.mock('@directus/env', () => ({
	useEnv: vi.fn().mockReturnValue({
		// `useEnv` merges defaults.ts, so the real one always carries this.
		AUTH_PROVIDERS: ['email'],
		AUTH_EMAIL_PROTOCOL: 'password',
		EMAIL_TEMPLATES_PATH: './templates',
		USERS_ADMIN_ACCESS_LIMIT: 3,
		USERS_APP_ACCESS_LIMIT: 3,
		USERS_API_ACCESS_LIMIT: 3,
		PUBLIC_URL: 'http://localhost:8055',
		EMAIL_VERIFICATION_TOKEN_TTL: '7d',
		USER_INVITE_URL_ALLOW_LIST: ['https://app.example.com/invite'],
		USER_REGISTER_URL_ALLOW_LIST: ['https://app.example.com/verify'],
		PASSWORD_RESET_URL_ALLOW_LIST: ['https://app.example.com/reset'],
		USER_RESET_PASSWORD_URL: 'https://front.example.com/reset-password',
		USER_VERIFY_EMAIL_URL: 'https://front.example.com/verify-email',
		USER_ACCEPT_INVITE_URL: 'https://front.example.com/accept-invite',
		USER_LOGIN_URL: 'https://front.example.com/login',
		USER_ACCOUNT_URL: 'https://front.example.com/account',
		REAUTHENTICATION_TTL: '5m',
		ACCOUNT_ATTEMPTS_WINDOW: '1h',
		SECRET: 'test-secret-of-32-characters-long',
	}),
}));

vi.mock('../permissions/modules/validate-remaining-admin/validate-remaining-admin-users.js');

vi.mock('../permissions/modules/validate-access/validate-access.js');

vi.mock('./proven-addresses.js');

// The resets read no settings here but where a test says so
vi.mock(
	'../auth/utils/account-attempts-limiter.js',
	async (importOriginal) => {
		const limiterModule = await importOriginal<
			typeof import('../auth/utils/account-attempts-limiter.js')
		>();

		return {
			spendAccountAttempt: vi.fn(async (
				...spendArgs: Parameters<typeof limiterModule.spendAccountAttempt>
			) => {
				if (spendArgs[1] !== 'password-reset') {
					await limiterModule.spendAccountAttempt(...spendArgs);
				}
			}),
		};
	},
);

vi.mock('../cache.js', async (importOriginal) => {
	return {
		...await importOriginal<typeof import('../cache.js')>(),
		clearSystemCache: vi.fn(),
	};
});

vi.mock('../utils/jwt.js', () => ({
	verifyJWT: vi.fn(),
}));

vi.mock(
	'../permissions/modules/process-payload/process-payload.js',
	async (importOriginal) => {
		const processModule = await importOriginal<
			typeof import('../permissions/modules/process-payload/process-payload.js')
		>();

		return { processPayload: vi.fn(processModule.processPayload) };
	},
);

// Only the providers a mail names are read there
vi.mock('../auth/auth-providers.js', () => {
	return {
		findProviderNameByKind: vi.fn((identityKind) => identityKind),
		findAuthProvider: vi.fn(),
		getAuthProvider: vi.fn(),
	};
});

vi.mock('../utils/stall.js', () => ({
	stall: vi.fn().mockResolvedValue(undefined),
}));

const testRoleId = '4ccdb196-14b3-4ed1-b9da-c1978be07ca2';

const schema = new SchemaBuilder()
	.collection('directus_users', (c) => {
		c.field('id').uuid().primary().options({
			nullable: false,
		});

		c.field('first_name').string();
		c.field('password').string();
		c.field('status').string();
		c.field('role').uuid();
	})
	.collection('directus_user_identities', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('kind').string();
		c.field('value').string();
		c.field('email').uuid();
		c.field('user_verified').uuid();
		c.field('date_created').timestamp();
		c.field('auth_data').json();
	})
	.collection('directus_user_emails', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('address').string();
		c.field('contact').boolean();
		c.field('date_created').timestamp();
	})
	.collection('directus_auth_events', (c) => {
		c.field('id').id();
		c.field('event').string();
		c.field('address').string();
		c.field('from_user').uuid();
		c.field('to_user').uuid();
		c.field('date_created').timestamp();
	})
	.collection('directus_comments', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user_updated').uuid();
	})
	.collection('directus_notifications', (c) => {
		c.field('id').id();
		c.field('sender').uuid();
	})
	.collection('directus_versions', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user_updated').uuid();
	})
	.build();

// Taken before the Users tests replace it on the prototype.
const itemsUpdateGroups = ItemsService.prototype.updateGroups;
const itemsDeleteMany = ItemsService.prototype.deleteMany;
const usersCheckPasswordPolicy = (UsersService.prototype as any).checkPasswordPolicy;
const usersClearUserSessions = (UsersService.prototype as any).clearUserSessions;
const usersInviteUrl = (UsersService.prototype as any).inviteUrl;

describe('Integration Tests', () => {
	const db = knex.default({ client: MockClient });
	const tracker = createTracker(db);

	afterEach(() => {
		tracker.reset();
	});

	describe('Services / Users', () => {
		const service = new UsersService({
			knex: db,
			schema,
		});

		const superCreateOneSpy = vi.spyOn(ItemsService.prototype, 'createOne')
			.mockResolvedValue('user-id-1');

		const superUpdateGroupsSpy = vi.spyOn(ItemsService.prototype, 'updateGroups')
			.mockResolvedValue(['user-id-2']);

		const checkUniqueEmailsSpy = vi
			.spyOn(UserEmailsService.prototype, 'checkUniqueEmails');

		const checkPasswordPolicySpy = vi
			.spyOn(UsersService.prototype as any, 'checkPasswordPolicy')
			.mockResolvedValue(() => vi.fn());

		const clearUserSessionsSpy = vi
			.spyOn(UsersService.prototype as any, 'clearUserSessions')
			.mockResolvedValue(() => vi.fn());

		afterEach(() => {
			vi.clearAllMocks();
		});

		describe('createMany', () => {
			vi.spyOn(ItemsService.prototype, 'createMany').mockResolvedValue([1]);

			it('leaves the address checks to their service (point 11 A)', async () => {
				await service.createMany([{
					emails: [{ address: 'test@example.com' }],
					password: 'testpassword',
				}]);

				expect(checkUniqueEmailsSpy).not.toBeCalled();

				expect(ItemsService.prototype.createMany).toHaveBeenCalledWith(
					[{
						emails: [{ address: 'test@example.com', contact: true }],
						password: 'testpassword',
					}],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.UserLimits },
				);
			});

			it('creates an address with no password (point 14 B)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([
					{ emails: [{ address: 'ann@example.com' }] },
				], opts);

				expect(opts.preMutationError).toBe(undefined);

				expect(ItemsService.prototype.createMany).toHaveBeenCalledWith(
					[{
						emails: [{ address: 'ann@example.com', contact: true }],
					}],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.UserLimits },
				);
			});

			it('creates a user from a create-shaped emails payload', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					emails: { create: [{ address: 'ada@example.com' }] },
					password: 'testpassword',
				}], opts);

				expect(opts.preMutationError).toBe(undefined);

				expect(ItemsService.prototype.createMany).toHaveBeenCalledWith(
					[{
						emails: {
							create: [{ address: 'ada@example.com', contact: true }],
						},
						password: 'testpassword',
					}],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.UserLimits },
				);
			});

			it('should not checkPasswordPolicy', async () => {
				await service.createMany([
					{ identities: [{ kind: 'github', value: 'octocat' }] },
				]);

				expect(checkPasswordPolicySpy).not.toBeCalled();
			});

			it('should checkPasswordPolicy once', async () => {
				await service.createMany([{
					emails: [{ address: 'test@example.com' }],
					password: 'testpassword',
				}]);

				expect(checkPasswordPolicySpy).toBeCalledTimes(1);
			});

			it('checks an empty password against the policy', async () => {
				await service.createMany([{
					emails: [{ address: 'test@example.com' }],
					password: '',
				}]);

				expect(checkPasswordPolicySpy).toHaveBeenCalledWith(['']);
			});

			it('skips a null password, as an update does', async () => {
				await service.createMany([
					{
						identities: [{ kind: 'github', value: 'octocat' }],
						password: null,
					},
					{
						emails: [{ address: 'second@example.com' }],
						password: 'testpassword',
					},
				]);

				expect(checkPasswordPolicySpy).toHaveBeenCalledWith(['testpassword']);
			});

			it.each([
				['email', 'emails', 'ada@example.com'],
				['provider', 'identities', 'github'],
				['external_identifier', 'identities', 'octocat'],
				['auth_data', 'identities', '{"refreshToken":"rotated"}'],
			])('refuses the key %s for "%s", even from an admin', async (
				identityKey,
				writtenKey,
				identityValue,
			) => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { role: 'admin', admin: true } as Accountability,
				}).createMany(
					[{
						emails: [{ address: 'ada@example.com' }],
						[identityKey]: identityValue,
					}],
					opts,
				);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: `Users have no "${identityKey}" field: write`
						+ ` "${writtenKey}" instead`,
				}));
			});

			it('flags a single address contact, whatever it sends (102 B)', async () => {
				await service.createMany([{
					emails: [{ address: 'ada@example.com', contact: false }],
					identities: [{ kind: 'github', value: 'octocat' }],
				}]);

				expect(ItemsService.prototype.createMany).toHaveBeenCalledWith(
					[{
						emails: [{ address: 'ada@example.com', contact: true }],
						identities: [{ kind: 'github', value: 'octocat' }],
					}],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.UserLimits },
				);
			});

			it('creates an account holding an identity and no address', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					identities: [
						{ kind: 'github', value: 'octocat' },
						{ kind: 'google', value: '12345' },
					],
				}], opts);

				expect(opts.preMutationError).toBe(undefined);

				expect(ItemsService.prototype.createMany).toHaveBeenCalledWith(
					[{
						identities: [
							{ kind: 'github', value: 'octocat' },
							{ kind: 'google', value: '12345' },
						],
					}],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.UserLimits },
				);
			});

			it('refuses several addresses none flagged contact (102 B)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					emails: [
						{ address: 'ada@example.com' },
						{ address: 'ada@example.org', contact: false },
					],
				}], opts);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'An account with several addresses flags one of them'
						+ ' "contact"',
				}));
			});

			it('refuses several addresses flagged contact (102 B)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					emails: {
						create: [
							{ address: 'ada@example.com', contact: true },
							{ address: 'ada@example.org', contact: true },
						],
					},
				}], opts);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'An account flags only one of its addresses "contact"',
				}));
			});

			it('passes several addresses one flagged contact (102 B)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					emails: [
						{ address: 'ada@example.com', contact: true },
						{ address: 'ada@example.org' },
					],
				}], opts);

				expect(opts.preMutationError).toBe(undefined);
			});

			it('refuses a created address\'s string contact (point 18 A)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					emails: [{ address: 'ada@example.com', contact: 'false' }],
				}], opts);

				expect(opts.preMutationError).toStrictEqual(
					new InvalidPayloadError({ reason: '"contact" must be a boolean' }),
				);
			});

			it.each(['contact_email', 'primary_identifier'])(
				'refuses writing the computed %s',
				async (computedField) => {
					const opts: MutationOptions = {};

					await service.createMany([{
						emails: [{ address: 'ada@example.com' }],
						[computedField]: 'ada@example.com',
					}], opts);

					expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
						reason: `"${computedField}" of "directus_users" is computed from`
							+ ' the addresses and the identities: write those instead',
					}));
				},
			);

			it.each([
				[{ first_name: 'Ada' }],
				[{ first_name: 'Ada', emails: [], identities: [] }],
				[{ first_name: 'Ada', emails: null, identities: null }],
			])('refuses a user without an address nor an identity, as %j (23 A)', async (
				userPayload,
			) => {
				const opts: MutationOptions = {};

				await service.createMany([userPayload], opts);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'A user needs an address or an identity',
				}));
			});

			it.each([
				[['email-id-4']],
				[[{ id: 'email-id-4', address: 'ada@example.com' }]],
				[{ update: [{ id: 'email-id-4', contact: true }] }],
			])('refuses a nested address named by id, as %j (point 28 A)', async (
				nestedEmails,
			) => {
				const opts: MutationOptions = {};

				await service.createMany(
					[{ emails: nestedEmails, password: 'testpassword' }],
					opts,
				);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'A new account can\'t name the address "email-id-4" by its id',
				}));
			});

			it.each([
				[['identity-id-4']],
				[[{ id: 'identity-id-4', kind: 'github', value: '12345' }]],
			])('refuses a nested identity named by id, as %j (point 28 A)', async (
				nestedIdentities,
			) => {
				const opts: MutationOptions = {};

				await service.createMany(
					[{ identities: nestedIdentities, password: 'testpassword' }],
					opts,
				);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'A new account can\'t name the identity "identity-id-4" by its'
						+ ' id',
				}));
			});

			it('creates a nested row whose id is null', async () => {
				const opts: MutationOptions = {};

				await service.createMany(
					[{
						emails: [{ id: null, address: 'ada@example.com' }],
						identities: [{ id: null, kind: 'github', value: '12345' }],
					}],
					opts,
				);

				expect(opts.preMutationError).toBe(undefined);
			});

			it.each([
				[
					{ identities: [{ kind: 'github', value: '1', verified: true }] },
					'A new identity takes no "verified"',
				],
				[
					{ emails: [{ address: 'ann@example.com', scope: 'openid' }] },
					'A new address takes no "scope"',
				],
			])('refuses an unknown key on a created row, as %j (28 A)', async (
				userPayload,
				refusalReason,
			) => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { admin: true } as Accountability,
				}).createMany([userPayload], opts);

				expect(opts.preMutationError)
					.toStrictEqual(new InvalidPayloadError({ reason: refusalReason }));
			});

			it.each([
				{ verified: true },
				{ date_verified: '2026-11-02T09:00:00.000Z' },
				{ user_verified: 'user-admin' },
			])('refuses an admin\'s address sending %j (246 A)', async (
				verificationKeys,
			) => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { admin: true } as Accountability,
				}).createMany([{
					emails: [{ address: 'ann@example.com', ...verificationKeys }],
				}], opts);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'An identity verifies an address: send its "mail-link"'
						+ ' identity instead',
				}));
			});

			it(oneLine`
				lets an admin add the mail-link identity of an address, verified on
				a date, by a user (246 A)
			`, async () => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { admin: true } as Accountability,
				}).updateMany(['user-id-62'], {
					identities: {
						create: [{
							kind: 'mail-link',
							value: 'email-id-4',
							email: 'email-id-4',
							user_verified: 'user-admin',
							date_created: '2026-11-02T09:00:00.000Z',
						}],
					},
				}, opts);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
			});

			it.each([
				[
					{ emails: [{ address: 'ann@example.com' }] },
					'Only the register, login and invite flows write an address',
				],
				[
					{ identities: [{ kind: 'github', value: '12345' }] },
					'Only the register, login and invite flows write an identity',
				],
			])('refuses a non-admin creating %j (88 A\')', async (
				userPayload,
				refusalReason,
			) => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: {
						user: 'user-eve',
						role: 'staff',
						admin: false,
					} as Accountability,
				}).createMany([userPayload], opts);

				expect(opts.preMutationError)
					.toStrictEqual(new InvalidPayloadError({ reason: refusalReason }));
			});

			it('should request user limits checks', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{}], opts);

				expect(opts.userIntegrityCheckFlags).toBe(UserIntegrityCheckFlag.UserLimits);
			});
		});

		describe('updateMany', () => {
			it('should not request user integrity checks if no relevant fields are changed', async () => {
				const opts: MutationOptions = {};

				await service.updateMany(['user-id-3'], {}, opts);

				expect(opts.userIntegrityCheckFlags).toBe(undefined);
				expect(clearUserSessionsSpy).not.toBeCalled();
			});

			it('should request all user integrity checks if role is changed', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				const onRequireUserIntegrityCheck = vi.fn();

				await service.updateMany(
					['8e2b4c10-5d3a-4f6e-9a7b-000000000004'],
					{ role: testRoleId },
					{ onRequireUserIntegrityCheck },
				);

				expect(onRequireUserIntegrityCheck)
					.toHaveBeenCalledWith(UserIntegrityCheckFlag.All);
			});

			it('should request all user integrity checks if status is changed to not "active"', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				const onRequireUserIntegrityCheck = vi.fn();

				await service.updateMany(
					['8e2b4c10-5d3a-4f6e-9a7b-000000000005'],
					{ status: 'inactive' },
					{ onRequireUserIntegrityCheck },
				);

				expect(onRequireUserIntegrityCheck)
					.toHaveBeenCalledWith(UserIntegrityCheckFlag.All);

				expect(clearUserSessionsSpy)
					.toHaveBeenCalledWith(['8e2b4c10-5d3a-4f6e-9a7b-000000000005']);
			});

			it('should request user limit checks if status is changed to "active"', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				const onRequireUserIntegrityCheck = vi.fn();

				await service.updateMany(
					['8e2b4c10-5d3a-4f6e-9a7b-000000000006'],
					{ status: 'active' },
					{ onRequireUserIntegrityCheck },
				);

				expect(onRequireUserIntegrityCheck)
					.toHaveBeenCalledWith(UserIntegrityCheckFlag.UserLimits);

				expect(clearUserSessionsSpy).not.toBeCalled();
			});

			it('should clear caches if role is changed', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				const clearCacheSpy = vi.spyOn(UsersService.prototype as any, 'clearCaches');

				await service.updateMany(
					['8e2b4c10-5d3a-4f6e-9a7b-000000000007'],
					{ role: testRoleId },
					{ onRequireUserIntegrityCheck: vi.fn() },
				);

				expect(clearCacheSpy).toHaveBeenCalled();
			});

			it('clears the caches once the parent transaction has committed', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				const transactionStates: string[][] = [];

				vi.mocked(clearSystemCache).mockImplementationOnce(async () => {
					transactionStates.push(
						tracker.history.transactions.map((trx) => trx.state),
					);
				});

				await transaction(db, async (trx) => {
					await new UsersService({ knex: trx, schema }).updateMany(
						['8e2b4c10-5d3a-4f6e-9a7b-000000000051'],
						{ role: testRoleId },
						{ onRequireUserIntegrityCheck: vi.fn() },
					);
				});

				expect(transactionStates).toEqual([['committed']]);
			});

			it('clears the caches when a users.update hook changes the role', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				const clearCacheSpy = vi.spyOn(UsersService.prototype as any, 'clearCaches');
				const onRequireUserIntegrityCheck = vi.fn();

				const giveRole = () => {
					return [{
						data: { first_name: 'Ada', role: testRoleId },
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000040'],
					}];
				};

				emitter.onFilter('users.update', giveRole);

				try {
					await service.updateMany(
						['8e2b4c10-5d3a-4f6e-9a7b-000000000040'],
						{ first_name: 'Ada' },
						{ onRequireUserIntegrityCheck },
					);
				}
				finally {
					emitter.offFilter('users.update', giveRole);
				}

				expect(onRequireUserIntegrityCheck)
					.toHaveBeenCalledWith(UserIntegrityCheckFlag.All);

				expect(clearCacheSpy).toHaveBeenCalled();
			});

			it('logs out the users a users.update hook suspends', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				const onRequireUserIntegrityCheck = vi.fn();

				const suspendUser = () => {
					return [{
						data: { first_name: 'Ada', status: 'suspended' },
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000041'],
					}];
				};

				emitter.onFilter('users.update', suspendUser);

				try {
					await service.updateMany(
						['8e2b4c10-5d3a-4f6e-9a7b-000000000041'],
						{ first_name: 'Ada' },
						{ onRequireUserIntegrityCheck },
					);
				}
				finally {
					emitter.offFilter('users.update', suspendUser);
				}

				expect(onRequireUserIntegrityCheck)
					.toHaveBeenCalledWith(UserIntegrityCheckFlag.All);

				expect(clearUserSessionsSpy)
					.toHaveBeenCalledWith(['8e2b4c10-5d3a-4f6e-9a7b-000000000041']);
			});

			it('should not checkUniqueEmails', async () => {
				await service.updateMany(['user-id-8'], {});

				expect(checkUniqueEmailsSpy).not.toBeCalled();
			});

			it('leaves a nested address to its service (rule 16 A)', async () => {
				await service.updateMany(
					['8e2b4c10-5d3a-4f6e-9a7b-000000000009'],
					{ emails: { create: [{ address: 'test@example.com' }] } },
				);

				expect(checkUniqueEmailsSpy).not.toBeCalled();

				expect(superUpdateGroupsSpy).toHaveBeenCalledWith(
					[{
						data: { emails: { create: [{ address: 'test@example.com' }] } },
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000009'],
					}],
					{},
				);
			});

			it.each([
				[
					{ emails: { update: [{ id: 'email-id-1', address: 'a@x.com' }] } },
					`"address"`,
				],
				[{ emails: [{ id: 'email-id-1', address: 'a@x.com' }] }, `"address"`],
				[
					{ emails: { update: [{ id: 'email-id-1', verified: true }] } },
					`"verified"`,
				],
				[{ emails: [{ id: 'email-id-1', user: 'user-id-53' }] }, `"user"`],
				[
					{ identities: { update: [{ id: 'identity-id-1', value: '9' }] } },
					`"value"`,
				],
				[{ identities: [{ id: 'identity-id-1', kind: 'github' }] }, `"kind"`],
				[{ identities: [{ id: 'identity-id-1', user: 'user-id-53' }] }, `"user"`],
			])('refuses a nested update of %j, naming %s', async (
				userPayload,
				refusedKey,
			) => {
				const opts: MutationOptions = {};

				await service.updateMany(['user-id-52'], userPayload, opts);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-52',
					new InvalidPayloadError({
						reason: `You can't change the ${refusedKey} value manually`,
					}),
				]]));
			});

			it('passes a nested address update of its contact flag', async () => {
				tracker.on.select('"directus_user_emails"').response([
					{ id: 'email-id-2', user: 'user-id-51', contact: false },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-51'],
					{ emails: [{ id: 'email-id-2', contact: true }] },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
				expect(checkUniqueEmailsSpy).not.toBeCalled();
			});

			it('passes a nested identity the account keeps', async () => {
				tracker.on.select('"directus_user_identities"').response([
					{ id: 'identity-id-2', user: 'user-id-51' },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-51'],
					{ identities: ['identity-id-2'] },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
			});

			it('refuses a nested update\'s string contact (point 18 A)', async () => {
				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-54'],
					{ emails: [{ id: 'email-id-3', contact: 'false' }] },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-54',
					new InvalidPayloadError({ reason: '"contact" must be a boolean' }),
				]]));
			});

			it('leaves a nested create\'s contact to its service (16 A)', async () => {
				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-54'],
					{
						emails: {
							create: [{ address: 'ada@example.com', contact: 'false' }],
						},
					},
					opts,
				);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
			});

			it.each([
				[['email-id-5']],
				[[{ id: 'email-id-5', contact: true }]],
				[{ update: [{ id: 'email-id-5', contact: true }] }],
			])('refuses naming an address of another user, as %j (point 28 A)', async (
				nestedEmails,
			) => {
				tracker.on.select('"directus_user_emails"').response([
					{ id: 'email-id-5', user: 'user-id-56', contact: true },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-55'],
					{ emails: nestedEmails },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-55',
					new ForbiddenError({
						reason: `The address "email-id-5" isn't one of the account's`,
					}),
				]]));
			});

			it('passes naming its own address under its upper-cased key', async () => {
				tracker.on.select('"directus_user_emails"').response([
					{
						id: '9b2e6c1a-3f4d-4e5a-8b6c-7d8e9f0a1b2c',
						user: '4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
						contact: true,
					},
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['4F1F6F0E-9A59-4C5E-8D4B-0C2A6F0D1E11'],
					{
						emails: {
							update: [{
								id: '9B2E6C1A-3F4D-4E5A-8B6C-7D8E9F0A1B2C',
								contact: true,
							}],
						},
					},
					opts,
				);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
			});

			it.each([
				[['identity-id-5']],
				[[{ id: 'identity-id-5' }]],
				[{ update: [{ id: 'identity-id-5' }] }],
			])('refuses naming an identity of another user, as %j (point 28 A)', async (
				nestedIdentities,
			) => {
				tracker.on.select('"directus_user_identities"').response([
					{ id: 'identity-id-5', user: 'user-id-56' },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-55'],
					{ identities: nestedIdentities },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-55',
					new ForbiddenError({
						reason: `The identity "identity-id-5" isn't one of the account's`,
					}),
				]]));
			});

			it('refuses unflagging the account\'s contact address (101 A)', async () => {
				tracker.on.select('"directus_user_emails"').response([
					{ id: 'email-id-7', user: 'user-id-59', contact: true },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-59'],
					{ emails: { update: [{ id: 'email-id-7', contact: false }] } },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-59',
					new InvalidPayloadError({
						reason: 'The address "email-id-7" is the account\'s contact'
							+ ' address: flag another one contact instead',
					}),
				]]));
			});

			it('unflags the contact address another one replaces (102 B)', async () => {
				tracker.on.select('"directus_user_emails"').response([
					{ id: 'email-id-7', user: 'user-id-59', contact: true },
					{ id: 'email-id-8', user: 'user-id-59', contact: false },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-59'],
					{
						emails: {
							update: [
								{ id: 'email-id-7', contact: false },
								{ id: 'email-id-8', contact: true },
							],
						},
					},
					opts,
				);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
			});

			it('refuses unflagging the contact named upper-cased (101 A)', async () => {
				tracker.on.select('"directus_user_emails"').response([
					{
						id: '9b2e6c1a-3f4d-4e5a-8b6c-7d8e9f0a1b2c',
						user: 'user-id-59',
						contact: true,
					},
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-59'],
					{
						emails: {
							update: [{
								id: '9B2E6C1A-3F4D-4E5A-8B6C-7D8E9F0A1B2C',
								contact: false,
							}],
						},
					},
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-59',
					new InvalidPayloadError({
						reason: 'The address "9b2e6c1a-3f4d-4e5a-8b6c-7d8e9f0a1b2c" is the'
							+ ' account\'s contact address: flag another one contact instead',
					}),
				]]));
			});

			it('refuses two nested addresses flagged contact (102 B)', async () => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { admin: true } as Accountability,
				}).updateMany(
					['user-id-65'],
					{
						emails: {
							create: [{ address: 'ada@example.com', contact: true }],
							update: [{ id: 'email-id-8', contact: true }],
						},
					},
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-65',
					new InvalidPayloadError({
						reason: 'An account flags only one of its addresses "contact"',
					}),
				]]));
			});

			it.each(['contact_email', 'primary_identifier'])(
				'refuses updating the computed %s',
				async (computedField) => {
					const opts: MutationOptions = {};

					await service.updateMany(
						['user-id-66'],
						{ [computedField]: 'ada@example.com' },
						opts,
					);

					expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
						'user-id-66',
						new InvalidPayloadError({
							reason: `"${computedField}" of "directus_users" is computed`
								+ ' from the addresses and the identities: write those'
								+ ' instead',
						}),
					]]));
				},
			);

			it('refuses naming one address for several users (point 28 A)', async () => {
				tracker.on.select('"directus_user_emails"').response([
					{ id: 'email-id-6', user: 'user-id-57', contact: true },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-57', 'user-id-58'],
					{ emails: ['email-id-6'] },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([
					[
						'user-id-57',
						new ForbiddenError({
							reason: `The address "email-id-6" isn't one of the account's`,
						}),
					],
					[
						'user-id-58',
						new ForbiddenError({
							reason: `The address "email-id-6" isn't one of the account's`,
						}),
					],
				]));
			});

			it.each([
				[{ emails: [] }],
				[{ identities: [] }],
				[{ emails: { delete: ['email-id-7'] } }],
				[{ identities: { delete: ['identity-id-7'] } }],
			])('leaves removing the rows with %j to their service (16 A)', async (
				userPayload,
			) => {
				const opts: MutationOptions = {};

				await service.updateMany(['user-id-59'], userPayload, opts);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
				expect(tracker.history.select).toStrictEqual([]);
			});

			it.each([
				[
					{
						identities: {
							create: [{ kind: 'github', value: '12345', verified: true }],
						},
					},
					'A new identity takes no "verified"',
				],
				[
					{
						emails: {
							create: [{ address: 'ann@example.com', scope: 'openid' }],
						},
					},
					'A new address takes no "scope"',
				],
			])('refuses a nested create with an unknown key, as %j (28 A)', async (
				userPayload,
				refusalReason,
			) => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { admin: true } as Accountability,
				}).updateMany(['user-id-62'], userPayload, opts);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-62',
					new InvalidPayloadError({ reason: refusalReason }),
				]]));
			});

			it.each([
				[
					{ emails: { create: [{ address: 'ann@example.com' }] } },
					'Only the register, login and invite flows write an address',
				],
				[
					{ identities: { create: [{ kind: 'github', value: '12345' }] } },
					'Only the register, login and invite flows write an identity',
				],
			])('refuses a non-admin nested create of %j (88 A\')', async (
				userPayload,
				refusalReason,
			) => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: {
						user: 'user-eve',
						role: 'staff',
						admin: false,
					} as Accountability,
				}).updateMany(['user-id-64'], userPayload, opts);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-64',
					new InvalidPayloadError({ reason: refusalReason }),
				]]));
			});

			it('should disallow updating multiple items to same email', async () => {
				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-10', 'user-id-11'],
					{ emails: { create: [{ address: 'test@example.com' }] } },
					opts,
				);

				expect(checkUniqueEmailsSpy).not.toHaveBeenCalled();

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([
					[
						'user-id-10',
						new RecordNotUniqueError({
							collection: 'directus_user_emails',
							field: 'address',
							value: null,
						}),
					],
					[
						'user-id-11',
						new RecordNotUniqueError({
							collection: 'directus_user_emails',
							field: 'address',
							value: null,
						}),
					],
				]));
			});

			it('should not checkPasswordPolicy', async () => {
				await service.updateMany(['user-id-12'], {});

				expect(checkPasswordPolicySpy).not.toBeCalled();
				expect(clearUserSessionsSpy).not.toBeCalled();
			});

			it('should checkPasswordPolicy once', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				await service.updateMany(
					['8e2b4c10-5d3a-4f6e-9a7b-000000000013'],
					{ password: 'testpassword' },
				);

				expect(checkPasswordPolicySpy).toBeCalledTimes(1);

				expect(clearUserSessionsSpy).toHaveBeenCalledWith(
					['8e2b4c10-5d3a-4f6e-9a7b-000000000013'],
					undefined,
				);
			});

			describe('the own account\'s credential writes (157 A)', () => {
				const ownService = new UsersService({
					knex: db,
					schema,
					accountability: {
						user: 'user-ada',
						session: 'session-ada',
						role: 'admin',
						admin: true,
					} as Accountability,
				});

				it.each([
					['sets the password', { password: 'n3w-pass' }],
					['clears the password', { password: null }],
					['sets the static token (314 A)', { token: 'thief-token' }],
					['clears the static token (314 A)', { token: null }],
					['adds an address', {
						emails: { create: [{ address: 'ada@example.com' }] },
					}],
					['adds an identity', {
						identities: { create: [{ kind: 'github', value: '12345' }] },
					}],
					['removes an address', { emails: { delete: ['email-id-7'] } }],
					['removes an identity', {
						identities: { delete: ['identity-id-7'] },
					}],
					['replaces the addresses', { emails: [] }],
					['replaces the identities', { identities: [] }],
				])('refuses one that %s, its session proving nothing lately', async (
					_writeName,
					userPayload,
				) => {
					tracker.on.select('directus_sessions').response(undefined);
					const opts: MutationOptions = {};

					await ownService.updateMany(['user-ada'], userPayload, opts);

					expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
						'user-ada',
						new ReauthenticationRequiredError(),
					]]));
				});

				it('passes a password set from a session proved lately', async () => {
					tracker.on.select('directus_sessions')
						.response({ last_reauthentication: new Date() });

					const opts: MutationOptions = {};

					await ownService.updateMany(
						['user-ada'],
						{ password: 'n3w-pass' },
						opts,
					);

					expect(opts.preMutationErrorsByKey).toBe(undefined);
				});

				it('leaves the contact flag unchecked', async () => {
					tracker.on.select('"directus_user_emails"').response([
						{ id: 'email-id-7', user: 'user-ada', contact: false },
					]);

					const opts: MutationOptions = {};

					await ownService.updateMany(
						['user-ada'],
						{ emails: { update: [{ id: 'email-id-7', contact: true }] } },
						opts,
					);

					expect(opts.preMutationErrorsByKey).toBe(undefined);

					expect(tracker.history.select).toMatchObject([
						{
							sql: oneLine`
								select * from "directus_user_emails" where "id" in (?)
							`,
						},
					]);
				});

				it('leaves another account\'s token unchecked (314 A)', async () => {
					const opts: MutationOptions = {};

					await ownService.updateMany(
						['user-bob'],
						{ token: 'bob-token' },
						opts,
					);

					expect(opts.preMutationErrorsByKey).toBe(undefined);
				});

				it('leaves another account\'s password unchecked', async () => {
					const opts: MutationOptions = {};

					await ownService.updateMany(
						['user-bob'],
						{ password: 'n3w-pass' },
						opts,
					);

					expect(opts.preMutationErrorsByKey).toBe(undefined);
					expect(tracker.history.select).toStrictEqual([]);
				});
			});

			describe('restricted auth fields', () => {
				describe('should disallow updates for non-admin users', () => {
					const service = new UsersService({
						knex: db,
						schema,
						accountability: { role: 'test', admin: false } as Accountability,
					});

					it('tfa_secret', async () => {
						const opts: MutationOptions = {};

						await service.updateMany([1], { tfa_secret: 'test' }, opts);

						expect(superUpdateGroupsSpy).toHaveBeenCalled();

						expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
							'1',
							new InvalidPayloadError({
								reason: `You can't change the "tfa_secret" value manually`,
							}),
						]]));
					});
				});

				describe.each([
					['non-admin users', { role: 'test', admin: false } as Accountability],
					['admin users', { role: 'admin', admin: true } as Accountability],
					['null accountability', null],
				])('refuses the identity keys for %s (points 7 B, 18 B)', (
					_,
					accountability,
				) => {
					const service = new UsersService({
						knex: db,
						schema,
						accountability,
					});

					it.each([
						['email', 'emails'],
						['provider', 'identities'],
						['external_identifier', 'identities'],
						['auth_data', 'identities'],
					])('%s', async (identityKey, writtenKey) => {
						const opts: MutationOptions = {};

						await service.updateMany(
							['user-id-14'],
							{ [identityKey]: 'test' },
							opts,
						);

						expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
							'user-id-14',
							new InvalidPayloadError({
								reason: `Users have no "${identityKey}" field: write`
									+ ` "${writtenKey}" instead`,
							}),
						]]));
					});
				});
			});
		});

		describe('updateBatch', () => {
			it('refuses a row that sets tfa_secret', async () => {
				const opts: MutationOptions = {};

				await service.updateBatch(
					[{ id: 'user-id-20', tfa_secret: 'secret' }],
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-20',
					new InvalidPayloadError({
						reason: `You can't change the "tfa_secret" value manually`,
					}),
				]]));
			});

			it('checks the password policy of every row', async () => {
				await service.updateBatch([
					{ id: 'user-id-21', password: 'first-password' },
					{ id: 'user-id-22', password: 'second-password' },
				]);

				expect(checkPasswordPolicySpy)
					.toHaveBeenNthCalledWith(1, ['first-password']);

				expect(checkPasswordPolicySpy)
					.toHaveBeenNthCalledWith(2, ['second-password']);
			});

			it('leaves each row\'s addresses to their service (16 A)', async () => {
				await service.updateBatch([
					{
						id: 'user-id-23',
						emails: { create: [{ address: 'first@example.com' }] },
					},
					{
						id: 'user-id-24',
						emails: { create: [{ address: 'second@example.com' }] },
					},
				]);

				expect(checkUniqueEmailsSpy).not.toBeCalled();
			});

			it('keeps each row\'s own error when several rows are refused', async () => {
				const opts: MutationOptions = {};

				// As ItemsService.updateGroups throws a stored refusal
				superUpdateGroupsSpy.mockRejectedValueOnce(new InvalidPayloadError({
					reason: `You can't change the "tfa_secret" value manually`,
				}));

				await expect(service.updateBatch([
					{ id: 'user-id-27', tfa_secret: 'secret' },
					{ id: 'user-id-28', email: 'second@example.com' },
				], opts)).rejects.toStrictEqual(new InvalidPayloadError({
					reason: `You can't change the "tfa_secret" value manually`,
				}));

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map<string, Error>([
					[
						'user-id-27',
						new InvalidPayloadError({
							reason: `You can't change the "tfa_secret" value manually`,
						}),
					],
					[
						'user-id-28',
						new InvalidPayloadError({
							reason: 'Users have no "email" field: write "emails" instead',
						}),
					],
				]));
			});

			it('requests the union of every row\'s integrity checks once', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				const onRequireUserIntegrityCheck = vi.fn();

				await service.updateBatch([
					{ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000029', status: 'active' },
					{ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000030', role: testRoleId },
				], { onRequireUserIntegrityCheck });

				expect(onRequireUserIntegrityCheck).toHaveBeenCalledTimes(1);

				expect(onRequireUserIntegrityCheck)
					.toHaveBeenCalledWith(UserIntegrityCheckFlag.All);
			});

			it('logs out the users a row suspends', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				tracker.on.update('directus_users').response(1);

				await service.updateBatch([
					{ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000031', status: 'suspended' },
					{ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000032', first_name: 'Ada' },
				], { onRequireUserIntegrityCheck: vi.fn() });

				expect(clearUserSessionsSpy).toHaveBeenCalledTimes(1);

				expect(clearUserSessionsSpy)
					.toHaveBeenCalledWith(['8e2b4c10-5d3a-4f6e-9a7b-000000000031']);
			});
		});

		describe('deleteMany', () => {
			vi.spyOn(ItemsService.prototype, 'deleteMany').mockResolvedValue(['user-id-15']);

			it('should validate remaining admin users', async () => {
				const getKeysByQuerySpy = vi
					.spyOn(ItemsService.prototype, 'getKeysByQuery')
					.mockResolvedValue([]);

				onTestFinished(() => {
					getKeysByQuerySpy.mockRestore();
				});

				const service = new UsersService({
					knex: db,
					schema,
					accountability: { role: 'test', admin: false } as Accountability,
				});

				await service.deleteMany(['user-id-16']);

				expect(validateRemainingAdminUsers).toHaveBeenCalled();
				expect(clearUserSessionsSpy).toBeCalled();
			});

			it(oneLine`
				unlinks the user from the comments and notifications through
				ItemsService, so the purge sees each row before and after the write, and
				skips the versions with none
			`, async () => {
				const unlinkCalls: unknown[] = [];

				const getKeysByQuerySpy = vi
					.spyOn(ItemsService.prototype, 'getKeysByQuery')
					.mockImplementation(async function (this: ItemsService, query) {
						unlinkCalls.push(['getKeysByQuery', this.collection, query]);

						return {
							directus_comments: ['c-1'],
							directus_notifications: [7],
							directus_versions: [],
						}[this.collection]!;
					});

				const updateManySpy = vi
					.spyOn(ItemsService.prototype, 'updateMany')
					.mockImplementation(async function (
						this: ItemsService,
						keys,
						data,
						opts,
					) {
						unlinkCalls.push([
							'updateMany',
							this.collection,
							this.accountability,
							keys,
							data,
							opts,
						]);

						return keys;
					});

				onTestFinished(() => {
					getKeysByQuerySpy.mockRestore();
					updateManySpy.mockRestore();
				});

				await service.deleteMany(['user-id-16']);

				expect(unlinkCalls).toEqual([
					[
						'getKeysByQuery',
						'directus_comments',
						{ filter: { user_updated: { _in: ['user-id-16'] } }, limit: -1 },
					],
					[
						'updateMany',
						'directus_comments',
						null,
						['c-1'],
						{ user_updated: null },
						{ emitEvents: false },
					],
					[
						'getKeysByQuery',
						'directus_notifications',
						{ filter: { sender: { _in: ['user-id-16'] } }, limit: -1 },
					],
					[
						'updateMany',
						'directus_notifications',
						null,
						[7],
						{ sender: null },
						{ emitEvents: false },
					],
					[
						'getKeysByQuery',
						'directus_versions',
						{ filter: { user_updated: { _in: ['user-id-16'] } }, limit: -1 },
					],
				]);
			});

			it(oneLine`
				unlinks 10 000 rows per update, since one statement past 65 535 keys would
				overflow Postgres's bind parameters
			`, async () => {
				const getKeysByQuerySpy = vi
					.spyOn(ItemsService.prototype, 'getKeysByQuery')
					.mockImplementation(async function (this: ItemsService) {
						return this.collection === 'directus_comments'
							? Array.from({ length: 10_001 }, (_, index) => index)
							: [];
					});

				const updateManySpy = vi
					.spyOn(ItemsService.prototype, 'updateMany')
					.mockImplementation(async (keys) => keys);

				onTestFinished(() => {
					getKeysByQuerySpy.mockRestore();
					updateManySpy.mockRestore();
				});

				await service.deleteMany(['user-id-16']);

				expect(updateManySpy.mock.calls).toEqual([
					[
						Array.from({ length: 10_000 }, (_, index) => index),
						{ user_updated: null },
						{ emitEvents: false },
					],
					[[10_000], { user_updated: null }, { emitEvents: false }],
				]);
			});
		});

		describe('invite', () => {
			const mailService = new MailService({
				schema,
			});

			vi.spyOn(UsersService.prototype as any, 'inviteUrl').mockImplementation(() => vi.fn());

			it('should invite new users', async () => {
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce(undefined);

				const service = new UsersService({
					knex: db,
					schema,
					accountability: { role: 'test', admin: true } as Accountability,
				});

				const promise = service.inviteUser('user@example.com', 'invite-role', null);

				await expect(promise).resolves.not.toThrow();

				expect(superCreateOneSpy.mock.lastCall![0]).toEqual(
					expect.objectContaining({
						emails: [{ address: 'user@example.com', contact: true }],
						status: 'invited',
						role: 'invite-role',
					}),
				);

				expect(mailService.send).toBeCalledTimes(1);
			});

			it('leaves an invited user with no password (round-6 3 A)', async () => {
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce(undefined);

				await service.inviteUser('ann@example.com', 'invite-role', null);

				expect(superCreateOneSpy.mock.lastCall![0])
					.not.toHaveProperty('password');
			});

			it('should re-send invites for invited users', async () => {
				const service = new UsersService({
					knex: db,
					schema,
					accountability: { role: 'test', admin: true } as Accountability,
				});

				// mock an invited user
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
					status: 'invited',
					role: 'invite-role',
				});

				const promise = service.inviteUser('user@example.com', 'invite-role', null);
				await expect(promise).resolves.not.toThrow();

				expect(superCreateOneSpy).not.toBeCalled();
				expect(mailService.send).toBeCalledTimes(1);
			});

			it('should not re-send invites for users in state other than invited', async () => {
				const service = new UsersService({
					knex: db,
					schema,
					accountability: { role: 'test', admin: true } as Accountability,
				});

				// mock an active user
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
					status: 'active',
					role: 'invite-role',
				});

				const promise = service.inviteUser('user@example.com', 'invite-role', null);
				await expect(promise).resolves.not.toThrow();

				expect(superCreateOneSpy).not.toBeCalled();
				expect(mailService.send).not.toBeCalled();
			});

			it('should update role when re-sent invite contains different role than user has', async () => {
				const service = new UsersService({
					knex: db,
					schema,
					accountability: { role: 'test', admin: true } as Accountability,
				});

				const mockUser = {
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000017',
					status: 'invited',
					role: 'existing-role',
				};

				// mock an invited user with different role
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce(mockUser);

				const promise = service.inviteUser('user@example.com', 'invite-role', null);
				await expect(promise).resolves.not.toThrow();

				expect(superUpdateGroupsSpy).toHaveBeenCalledWith(
					[{ data: { role: 'invite-role' }, keys: [mockUser.id] }],
					expect.anything(),
				);
			});

			it(
				'refuses re-inviting an invited user to a URL off the allow list',
				async () => {
					vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
						.mockResolvedValueOnce({ status: 'invited', role: 'invite-role' });

					const promise = service.inviteUser(
						'user@example.com',
						'invite-role',
						'https://elsewhere.example.com/invite',
					);

					await expect(promise).rejects.toEqual(new InvalidPayloadError({
						reason: 'URL "https://elsewhere.example.com/invite" '
							+ 'can\'t be used to invite users',
					}));

					expect(mailService.send).not.toBeCalled();
				},
			);

			it(
				'refuses inviting an active user to a URL off the allow list',
				async () => {
					vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
						.mockResolvedValueOnce({ status: 'active', role: 'other-role' });

					const promise = service.inviteUser(
						'user@example.com',
						'invite-role',
						'https://elsewhere.example.com/invite',
					);

					await expect(promise).rejects.toEqual(new InvalidPayloadError({
						reason: 'URL "https://elsewhere.example.com/invite" '
							+ 'can\'t be used to invite users',
					}));
				},
			);
		});

		describe('invite by a non-admin (88 A\')', () => {
			it(oneLine`
				checks the inviter's users create permission, then writes the
				address under the inviter, past its permissions (88 invite A)
			`, async () => {
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce(undefined);

				vi.mocked(processPayload).mockResolvedValueOnce({
					role: 'invite-role',
					status: 'invited',
				});

				const inviterAccountability = {
					user: 'user-eve',
					role: 'staff',
					admin: false,
				} as Accountability;

				await new UsersService({
					knex: db,
					schema,
					accountability: inviterAccountability,
				}).inviteUser('ann@example.com', 'invite-role', null);

				expect(processPayload).toHaveBeenCalledWith(
					{
						accountability: inviterAccountability,
						action: 'create',
						collection: 'directus_users',
						payload: { role: 'invite-role', status: 'invited' },
						nested: [],
					},
					{ knex: db, schema },
				);

				expect(superCreateOneSpy).toHaveBeenCalledWith(
					{
						role: 'invite-role',
						status: 'invited',
						emails: [{ address: 'ann@example.com', contact: true }],
					},
					{},
				);

				// 88 invite A: the activity and revisions name the inviter
				expect(superCreateOneSpy.mock.contexts[0]).toMatchObject({
					accountability: { user: 'user-eve', role: 'staff', admin: true },
				});
			});
		});

		describe('acceptInvite', () => {
			it('should reject a token whose scope is not "invite" (users.ts L420)', async () => {
				vi.mocked(verifyJWT).mockReturnValue({ email: 'user@example.com', scope: 'password-reset' } as any);

				const getUserByEmailSpy = vi.spyOn(UsersService.prototype as any, 'getUserByEmail');

				const promise = service.acceptInvite('bad-token', 'new-password');

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Not an invite token');

				expect(getUserByEmailSpy).not.toBeCalled();
			});

			it('refuses an address holding no pending invite', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ann@example.com',
					scope: 'invite',
				} as any);

				tracker.on.select('"directus_user_emails"').response(undefined);

				await expect(service.acceptInvite('invite-token', 'new-password'))
					.rejects.toStrictEqual(new InvalidPayloadError({
						reason: 'Email address ann@example.com hasn\'t been invited',
					}));

				expect(superUpdateGroupsSpy).not.toHaveBeenCalled();
			});

			it('verifies the invited address (point 1.7 A)', async () => {
				vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

				onTestFinished(() => {
					vi.useRealTimers();
				});

				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ann@example.com',
					scope: 'invite',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000b0',
						status: 'invited',
						email: 'ann@example.com',
					});

				const writtenInTransaction: boolean[] = [];

				superUpdateGroupsSpy.mockImplementation(async function (this: any) {
					writtenInTransaction.push(this.knex.isTransaction === true);

					return ['8e2b4c10-5d3a-4f6e-9a7b-0000000000b0'];
				});

				await new UsersService({
					knex: db,
					schema,
					accountability: { user: null, ip: '203.0.113.7' } as any,
				}).acceptInvite('invite-token', 'new-password');

				expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([[
					{
						knex: expect.any(Function),
						schema,
						requester: {
							user: '8e2b4c10-5d3a-4f6e-9a7b-0000000000b0',
							ip: '203.0.113.7',
						},
						bypassEmitAction: expect.any(Function),
					},
					'8e2b4c10-5d3a-4f6e-9a7b-0000000000b0',
					'ann@example.com',
					'mail-link',
				]]);

				expect(vi.mocked(writeProvenAddress).mock.calls[0]![0])
					.toHaveProperty('knex.isTransaction', true);

				expect(writtenInTransaction).toStrictEqual([true]);
			});
		});

		describe('resetPassword', () => {
			it('should reject a token whose scope is not "password-reset" (users.ts L625)', async () => {
				vi.mocked(verifyJWT).mockReturnValue({ email: 'user@example.com', scope: 'invite', hash: 'abc' } as any);

				const promise = service.resetPassword('bad-token', 'new-password');

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Not a password reset token');
			});

			it('should reject a password-reset token without a hash (users.ts L625)', async () => {
				vi.mocked(verifyJWT).mockReturnValue({ email: 'user@example.com', scope: 'password-reset', hash: '' } as any);

				const promise = service.resetPassword('bad-token', 'new-password');

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Not a password reset token');
			});

			it('should reject when the target user is not active (users.ts L640)', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'user@example.com',
					scope: 'password-reset',
					hash: 'some-hash',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'checkPasswordPolicy')
					.mockResolvedValue(undefined);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
					id: 'user-id-reset-1',
					status: 'suspended',
					password: 'hashed',
				});

				const promise = service.resetPassword('reset-token', 'new-password');

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Inactive user');
			});

			it('activates and verifies an unverified account (309 A)', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: '8e2b4c10-5d3a-4f6e-9a7b-000000000309',
						status: 'unverified',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: false,
						emailContact: true,
					});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });

				tracker.on.select('"directus_user_emails"').response([]);

				tracker.on.select('directus_users')
					.response({ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000309' });

				await expect(service.resetPassword('reset-token', 'new-password'))
					.resolves.toBeUndefined();

				expect(superUpdateGroupsSpy).toHaveBeenNthCalledWith(
					1,
					[{
						data: { password: 'new-password', status: 'active' },
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000309'],
					}],
					expect.anything(),
				);

				expect(writeProvenAddress).toHaveBeenCalledExactlyOnceWith(
					expect.anything(),
					'8e2b4c10-5d3a-4f6e-9a7b-000000000309',
					'ada@example.com',
					'mail-link',
				);
			});

			it.each([
				['suspended'],
				['invited'],
				['draft'],
				['archived'],
			])('refuses an account with the status %j (309 A)', async (status) => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status,
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: true,
						emailContact: true,
					});

				await expect(service.resetPassword('reset-token', 'new-password'))
					.rejects.toStrictEqual(new ForbiddenError({ reason: 'Inactive user' }));

				expect(superUpdateGroupsSpy).not.toHaveBeenCalled();
			});

			it(oneLine`
				should reject when the token hash does not match the user (users.ts
				L646)
			`, async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'user@example.com',
					scope: 'password-reset',
					hash: 'mismatching-hash',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'checkPasswordPolicy')
					.mockResolvedValue(undefined);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-reset-2',
						status: 'active',
						password: 'hashed',
					});

				const promise = service.resetPassword('reset-token', 'new-password');

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Bad user credentials');
			});

			it('sets the first password of an account (point 16 A)', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'user@example.com',
					scope: 'password-reset',
					hash: '33c587',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'checkPasswordPolicy')
					.mockResolvedValue(undefined);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: '8e2b4c10-5d3a-4f6e-9a7b-000000000160',
						status: 'active',
						password: null,
						emailVerified: true,
						emailContact: true,
					});

				tracker.on.select('directus_users')
					.response({ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000160' });

				await expect(service.resetPassword('reset-token', 'new-password'))
					.resolves.toBeUndefined();

				expect(superUpdateGroupsSpy).toHaveBeenNthCalledWith(
					1,
					[{
						data: { password: 'new-password', status: 'active' },
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000160'],
					}],
					expect.anything(),
				);
			});
		});

		describe('requestPasswordReset', () => {
			it.each([
				{
					acceptLanguage: 'fr-FR,fr;q=0.9,en;q=0.8',
					savedLanguage: 'en-US',
					subject: 'Demande de réinitialisation du mot de passe',
					mailLanguage: 'fr',
				},
				{
					acceptLanguage: undefined,
					savedLanguage: 'fr-FR',
					subject: 'Demande de réinitialisation du mot de passe',
					mailLanguage: 'fr',
				},
				{
					acceptLanguage: 'de-DE',
					savedLanguage: 'de-DE',
					subject: 'Password Reset Request',
					mailLanguage: 'en',
				},
			])('mails in $mailLanguage given $acceptLanguage, $savedLanguage', async (
				{ acceptLanguage, savedLanguage, subject, mailLanguage },
			) => {
				tracker.on.select('select "id", "address", "contact"').response([]);
				tracker.on.select('select "kind", "email"').response([]);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-req-2',
						status: 'active',
						password: null,
						language: savedLanguage,
						email: 'user@example.com',
						emailVerified: true,
						emailContact: true,
					});

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);

				await requestStore.run(
					{
						acceptLanguage,
						scopedCachePurged: { purged: [], queuedPurges: [] },
					},
					() => service.requestPasswordReset('user@example.com', null),
				);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'user@example.com',
					template: {
						name: 'password-reset',
						language: mailLanguage,
						data: {
							url: 'https://front.example.com/reset-password'
								+ '?token=reset-token',
							email: 'user@example.com',
						},
						codedSubject: subject,
					},
				}]]);
			});

			it('mails all in en over a custom template in en only (3 A)', async () => {
				const testEnv = vi.mocked(useEnv)();

				const customTemplatesPath = mkdtempSync(
					path.join(tmpdir(), 'mail-templates-'),
				);

				writeFileSync(
					path.join(customTemplatesPath, 'password-reset.liquid'),
					'Reset {{ url }}',
				);

				testEnv['EMAIL_TEMPLATES_PATH'] = customTemplatesPath;

				onTestFinished(() => {
					testEnv['EMAIL_TEMPLATES_PATH'] = './templates';
					rmSync(customTemplatesPath, { recursive: true });
				});

				tracker.on.select('select "id", "address", "contact"').response([]);
				tracker.on.select('select "kind", "email"').response([]);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-req-2',
						status: 'active',
						password: null,
						language: 'fr-FR',
						email: 'user@example.com',
						emailVerified: true,
						emailContact: true,
					});

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);

				await requestStore.run(
					{
						acceptLanguage: 'fr-FR',
						scopedCachePurged: { purged: [], queuedPurges: [] },
					},
					() => service.requestPasswordReset('user@example.com', null),
				);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'user@example.com',
					template: {
						name: 'password-reset',
						language: 'en',
						data: {
							url: 'https://front.example.com/reset-password'
								+ '?token=reset-token',
							email: 'user@example.com',
						},
						codedSubject: 'Password Reset Request',
					},
				}]]);
			});

			it('should reject when the target user is not active (users.ts L575)', async () => {
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
					id: 'user-id-req-1',
					status: 'suspended',
				});

				const promise = service.requestPasswordReset('user@example.com', null);

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Inactive user');
			});

			it('mails an unverified account its reset (309 A)', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ public_registration: false },
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'unverified',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: false,
						emailContact: true,
					});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });
				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);

				await service.requestPasswordReset('ada@example.com', null);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'ada@example.com',
					template: {
						name: 'password-reset-unverified',
						language: 'en',
						data: {
							url: 'https://front.example.com/reset-password'
								+ '?token=reset-token',
							email: 'ada@example.com',
							newAccountUrl: '',
						},
						codedSubject: 'Password Reset Request',
					},
				}]]);
			});

			it.each([
				['suspended'],
				['invited'],
				['draft'],
				['archived'],
			])('mails nothing to an account with the status %j (309 A)', async (
				status,
			) => {
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status,
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: true,
						emailContact: true,
					});

				await expect(service.requestPasswordReset('ada@example.com', null))
					.rejects.toStrictEqual(new ForbiddenError({ reason: 'Inactive user' }));

				expect(MailService.prototype.send).not.toHaveBeenCalled();
			});

			it('mails an account without a password (point 16 A)', async () => {
				tracker.on.select('select "id", "address", "contact"').response([]);
				tracker.on.select('select "kind", "email"').response([]);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-req-2',
						status: 'active',
						password: null,
						email: 'user@example.com',
						emailVerified: true,
						emailContact: true,
					});

				const signToken = vi.spyOn(jwt, 'sign')
					.mockReturnValueOnce('reset-token' as any);

				await service.requestPasswordReset('user@example.com', null);

				expect(signToken).toHaveBeenCalledWith(
					{
						email: 'user@example.com',
						scope: 'password-reset',
						hash: '33c587',
					},
					expect.anything(),
					{ expiresIn: '1d', issuer: 'directus' },
				);

				expect(MailService.prototype.send).toHaveBeenCalledWith({
					to: 'user@example.com',
					template: {
						name: 'password-reset',
						language: 'en',
						data: {
							url: 'https://front.example.com/reset-password'
								+ '?token=reset-token',
							email: 'user@example.com',
						},
						codedSubject: 'Password Reset Request',
					},
				});
			});
		});

		describe('registerUser', () => {
			it('should reject when public registration is disabled (users.ts L464)', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValueOnce(
					withMeta({ public_registration: false }, { scopedCacheFingerprints: [] }),
				);

				const promise = service.registerUser({ email: 'user@example.com', password: 'new-password' });

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Public registration is disabled');
			});

			it('refuses when AUTH_PROVIDERS leaves email out', async () => {
				const testEnv = vi.mocked(useEnv)();

				const foundAllowRegistration
					= testEnv['AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION'];

				testEnv['AUTH_PROVIDERS'] = ['github'];
				testEnv['AUTH_GITHUB_PROTOCOL'] = 'oauth2';
				testEnv['AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION'] = true;

				onTestFinished(() => {
					testEnv['AUTH_PROVIDERS'] = ['email'];
					delete testEnv['AUTH_GITHUB_PROTOCOL'];

					testEnv['AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION']
						= foundAllowRegistration;
				});

				vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValueOnce(
					withMeta({ public_registration: true }, { scopedCacheFingerprints: [] }),
				);

				await expect(service.registerUser({
					email: 'user@example.com',
					password: 'new-password',
				})).rejects.toStrictEqual(new ForbiddenError({
					reason: 'Public registration is disabled',
				}));
			});

			it('should reject when the email fails the configured email filter (users.ts L489)', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValueOnce(
					withMeta({
						public_registration: true,
						public_registration_email_filter: {
							email: { _ends_with: '@allowed.com' },
						},
					}, { scopedCacheFingerprints: [] }),
				);

				const promise = service.registerUser({ email: 'user@example.com', password: 'new-password' });

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Invalid payload');
			});

			it('refuses a domain receiving no mail (172.1 A)', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValueOnce(
					withMeta({ public_registration: true }, { scopedCacheFingerprints: [] }),
				);

				vi.mocked(resolveMx).mockRejectedValueOnce(
					Object.assign(new Error('queryMx ENOTFOUND gmail.fr'), {
						code: 'ENOTFOUND',
					}),
				);

				await expect(service.registerUser({
					email: 'eve@gmail.fr',
					password: 'new-password',
				})).rejects.toStrictEqual(
					new InvalidPayloadError({ reason: '"gmail.fr" receives no mail' }),
				);

				expect(vi.mocked(resolveMx).mock.calls).toStrictEqual([['gmail.fr']]);
				expect(vi.mocked(stall).mock.calls.length).toBe(1);
				expect(tracker.history.select).toStrictEqual([]);
				expect(superCreateOneSpy).not.toHaveBeenCalled();
			});

			it('answers 503 while the DNS server doesn\'t answer (172.1 A)', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValueOnce(
					withMeta({ public_registration: true }, { scopedCacheFingerprints: [] }),
				);

				vi.mocked(resolveMx).mockRejectedValueOnce(
					Object.assign(new Error('queryMx ETIMEOUT example.com'), {
						code: 'ETIMEOUT',
					}),
				);

				await expect(service.registerUser({
					email: 'eve@example.com',
					password: 'new-password',
				})).rejects.toStrictEqual(new ServiceUnavailableError({
					service: 'dns',
					reason: 'Could not check that "example.com" receives mail: "ETIMEOUT"',
				}));

				expect(superCreateOneSpy).not.toHaveBeenCalled();
			});

			it('registers an active user, mailing nothing', async () => {
				vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

				onTestFinished(() => {
					vi.useRealTimers();
				});

				vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValueOnce(
					withMeta({ public_registration: true }, { scopedCacheFingerprints: [] }),
				);

				tracker.on.select('"directus_user_emails"').response(undefined);

				await service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
				}, '203.0.113.7');

				expect(superCreateOneSpy.mock.calls).toStrictEqual([[{
					emails: [{
						address: 'ada@example.com',
						contact: true,
					}],
					password: 'new-password',
					role: null,
					status: 'active',
					first_name: null,
					last_name: null,
				}, { bypassEmitAction: expect.any(Function) }]]);

				expect(vi.mocked(ItemsService.prototype.createMany).mock.calls)
					.toStrictEqual([[[{
						from_user: null,
						to_user: 'user-id-1',
						event: 'address_register',
						address: 'ada@example.com',
						user_created: 'user-id-1',
						ip: '203.0.113.7',
						date_created: new Date(1_764_460_800_000),
					}], { bypassEmitAction: expect.any(Function) }]]);

				expect(vi.mocked(ItemsService.prototype.createMany).mock.contexts[0])
					.toMatchObject({
						collection: 'directus_auth_events',
						accountability: null,
					});

				expect(vi.mocked(ItemsService.prototype.createMany).mock.contexts[0])
					.toHaveProperty('knex.isTransaction', true);

				expect(superCreateOneSpy.mock.contexts[0])
					.toHaveProperty('knex.isTransaction', true);

				expect(MailService.prototype.send).not.toHaveBeenCalled();
				expect(vi.mocked(stall).mock.calls.length).toBe(1);
			});

			it.each([
				[true, false],
				[false, true],
				[false, false],
			])(oneLine`
				refuses an address an active account holds, mailed verification %s and
				address verified %s (184.2 A)
			`, async (mailsVerification, emailVerified) => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: mailsVerification,
					}, { scopedCacheFingerprints: [] }));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-1',
						status: 'active',
						email: 'held@example.com',
						emailVerified,
					});

				await expect(service.registerUser({
					email: 'held@example.com',
					password: 'new-password',
				})).rejects.toStrictEqual(new RecordNotUniqueError({
					collection: 'directus_user_emails',
					field: 'address',
					value: null,
				}));

				expect(superCreateOneSpy).not.toHaveBeenCalled();
				expect(MailService.prototype.send).not.toHaveBeenCalled();
				expect(vi.mocked(stall).mock.calls.length).toBe(1);
			});

			it('refuses a weak password, the address unread (184.1 A)', async () => {
				checkPasswordPolicySpy.mockImplementationOnce(usersCheckPasswordPolicy);

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }))
					.mockResolvedValueOnce(withMeta(
						{ auth_password_policy: '/^.{12,}$/' },
						{ scopedCacheFingerprints: [] },
					));

				await expect(service.registerUser({
					email: 'held@example.com',
					password: 'short',
				})).rejects.toStrictEqual(new FailedValidationError(
					joiValidationErrorItemToErrorExtensions({
						message: `Provided password doesn't match password policy`,
						path: ['password'],
						type: 'custom.pattern.base',
						context: { value: 'short' },
					}),
				));

				expect(tracker.history.select).toStrictEqual([]);
				expect(MailService.prototype.send).not.toHaveBeenCalled();
				expect(vi.mocked(stall).mock.calls.length).toBe(1);
			});

			it('tells the holder of a verified address by mail (184.1 A)', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }))
					.mockResolvedValueOnce(withMeta(
						{ auth_login_attempts: null },
						{ scopedCacheFingerprints: [] },
					));

				tracker.on.select('"directus_user_emails"').response({
					id: 'email-ada',
					user: 'user-ada',
					address: 'Ada@Example.com',
				});

				tracker.on.select('select "id" from "directus_user_identities"')
					.response({ id: 'identity-ada' });

				tracker.on.select('select "id", "role"').response({
					id: 'user-ada',
					role: null,
					status: 'active',
					password: 'hashed',
				});

				tracker.on.select('"directus_user_identities"')
					.response([{ kind: 'google' }]);

				tracker.on.select('select "password"').response({ password: 'hashed' });

				await expect(service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
				})).resolves.toBe(undefined);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'Ada@Example.com',
					template: {
						name: 'user-registration-held',
						language: 'en',
						data: {
							url: 'https://front.example.com/login',
							providers: 'Google or a password',
						},
						codedSubject: 'You already have an account',
					},
				}]]);

				expect(superCreateOneSpy).not.toHaveBeenCalled();
				expect(vi.mocked(stall).mock.calls.length).toBe(1);
			});

			it.each([
				{
					language: null,
					mailLanguage: 'en',
					subject: 'You already have an account',
				},
				{
					language: 'fr-FR',
					mailLanguage: 'fr',
					subject: 'Vous avez déjà un compte',
				},
			])('links a holder without a login to the reset page, $language', async (
				{ language, mailLanguage, subject },
			) => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }))
					.mockResolvedValueOnce(withMeta(
						{ auth_login_attempts: null },
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						email: 'ada@example.com',
						emailVerified: true,
						language,
					});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: null });

				await service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
				});

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'ada@example.com',
					template: {
						name: 'user-registration-held',
						language: mailLanguage,
						data: {
							url: 'https://front.example.com/reset-password',
							providers: '',
						},
						codedSubject: subject,
					},
				}]]);
			});

			it('logs a failing mail to the holder (184.1 A)', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }))
					.mockResolvedValueOnce(withMeta(
						{ auth_login_attempts: null },
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						email: 'ada@example.com',
						emailVerified: true,
					});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });

				const mailError = new Error('SMTP down');
				vi.mocked(MailService.prototype.send).mockRejectedValueOnce(mailError);
				const logError = vi.spyOn(useLogger(), 'error').mockReturnValue();
				onTestFinished(() => logError.mockRestore());

				await service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
				});

				await vi.waitFor(() => {
					expect(logError.mock.calls)
						.toStrictEqual([[mailError, 'Could not send the account mail']]);
				});
			});

			it.each([
				{
					customTemplate: 'password-reset.liquid',
					subject: 'Vous avez déjà un compte',
					mailLanguage: 'fr',
					providers: 'Google ou un mot de passe',
				},
				{
					customTemplate: 'user-registration-held.liquid',
					subject: 'You already have an account',
					mailLanguage: 'en',
					providers: 'Google or a password',
				},
			])('tells the holder in $mailLanguage, $customTemplate custom (3 A)', async (
				{ customTemplate, subject, mailLanguage, providers },
			) => {
				const testEnv = vi.mocked(useEnv)();

				const customTemplatesPath = mkdtempSync(
					path.join(tmpdir(), 'mail-templates-'),
				);

				writeFileSync(path.join(customTemplatesPath, customTemplate), 'Custom');
				testEnv['EMAIL_TEMPLATES_PATH'] = customTemplatesPath;

				onTestFinished(() => {
					testEnv['EMAIL_TEMPLATES_PATH'] = './templates';
					rmSync(customTemplatesPath, { recursive: true });
				});

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }))
					.mockResolvedValueOnce(withMeta(
						{ auth_login_attempts: null },
						{ scopedCacheFingerprints: [] },
					));

				tracker.on.select('"directus_user_emails"').response({
					id: 'email-ada',
					user: 'user-ada',
					address: 'Ada@Example.com',
				});

				tracker.on.select('select "id" from "directus_user_identities"')
					.response({ id: 'identity-ada' });

				tracker.on.select('select "id", "role"').response({
					id: 'user-ada',
					role: null,
					status: 'active',
					password: 'hashed',
					language: 'fr-FR',
				});

				tracker.on.select('"directus_user_identities"')
					.response([{ kind: 'google' }]);

				tracker.on.select('select "password"').response({ password: 'hashed' });

				await expect(service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
				})).resolves.toBe(undefined);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'Ada@Example.com',
					template: {
						name: 'user-registration-held',
						language: mailLanguage,
						data: {
							url: 'https://front.example.com/login',
							providers,
						},
						codedSubject: subject,
					},
				}]]);

				expect(superCreateOneSpy).not.toHaveBeenCalled();
				expect(vi.mocked(stall).mock.calls.length).toBe(1);
			});

			it.each([
				{
					acceptLanguage: 'en-US',
					savedLanguage: 'fr-FR',
					subject: 'Vous avez déjà un compte',
					mailLanguage: 'fr',
					providers: 'Google ou un mot de passe',
				},
				{
					acceptLanguage: 'fr-FR',
					savedLanguage: null,
					subject: 'You already have an account',
					mailLanguage: 'en',
					providers: 'Google or a password',
				},
			])(oneLine`
				tells the holder in $mailLanguage, saved $savedLanguage, asked
				$acceptLanguage (4 A)
			`, async (
				{ acceptLanguage, savedLanguage, subject, mailLanguage, providers },
			) => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }))
					.mockResolvedValueOnce(withMeta(
						{ auth_login_attempts: null },
						{ scopedCacheFingerprints: [] },
					));

				tracker.on.select('"directus_user_emails"').response({
					id: 'email-ada',
					user: 'user-ada',
					address: 'Ada@Example.com',
				});

				tracker.on.select('select "id" from "directus_user_identities"')
					.response({ id: 'identity-ada' });

				tracker.on.select('select "id", "role"').response({
					id: 'user-ada',
					role: null,
					status: 'active',
					password: 'hashed',
					language: savedLanguage,
				});

				tracker.on.select('"directus_user_identities"')
					.response([{ kind: 'google' }]);

				tracker.on.select('select "password"').response({ password: 'hashed' });

				await requestStore.run(
					{
						acceptLanguage,
						scopedCachePurged: { purged: [], queuedPurges: [] },
					},
					() => {
						return service.registerUser({
							email: 'ada@example.com',
							password: 'new-password',
						});
					},
				);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'Ada@Example.com',
					template: {
						name: 'user-registration-held',
						language: mailLanguage,
						data: {
							url: 'https://front.example.com/login',
							providers,
						},
						codedSubject: subject,
					},
				}]]);
			});

			it(oneLine`
				mails the holder auth_login_attempts times whatever the casing, then
				answers the same without a mail (184.1 A)
			`, async () => {
				vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

				onTestFinished(() => {
					vi.useRealTimers();
				});

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }))
					.mockResolvedValueOnce(withMeta(
						{ auth_login_attempts: 1 },
						{ scopedCacheFingerprints: [] },
					))
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }))
					.mockResolvedValueOnce(withMeta(
						{ auth_login_attempts: 1 },
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						email: 'Limited@Example.com',
						emailVerified: true,
					})
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						email: 'limited@example.com',
						emailVerified: true,
					});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });
				const logWarning = vi.spyOn(useLogger(), 'warn').mockReturnValue();
				onTestFinished(() => logWarning.mockRestore());

				await service.registerUser({
					email: 'limited@example.com',
					password: 'new-password',
				});

				await expect(service.registerUser({
					email: 'limited@example.com',
					password: 'new-password',
				})).resolves.toBe(undefined);

				expect(vi.mocked(MailService.prototype.send).mock.calls.length).toBe(1);
				expect(vi.mocked(stall).mock.calls.length).toBe(2);

				expect(logWarning.mock.calls).toStrictEqual([[
					new HitRateLimitError({
						limit: 1,
						reset: new Date(1_764_464_400_000),
					}),
					'Account mail of a registered address not sent',
				]]);
			});

			it('mails a verification: email_verified true (81 C)', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValueOnce(
					withMeta({
						public_registration: true,
						public_registration_verify_email: true,
						public_registration_email_filter: {
							email_verified: { _neq: true },
						},
					}, { scopedCacheFingerprints: [] }),
				);

				await expect(service.registerUser({
					email: 'user@example.com',
					password: 'new-password',
				})).rejects.toStrictEqual(new ForbiddenError({
					reason: 'Invalid payload',
				}));
			});
		});

		describe('password policy', () => {
			it('accepts any password when no policy is set', async () => {
				checkPasswordPolicySpy.mockImplementationOnce(usersCheckPasswordPolicy);

				const readSingleton = vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ auth_password_policy: null },
						{ scopedCacheFingerprints: [] },
					));

				const opts: MutationOptions = {};

				await service.createMany([{
					emails: [{ address: 'ada@example.com' }],
					password: 'x',
				}], opts);

				expect(opts.preMutationError).toBe(undefined);

				expect(readSingleton)
					.toHaveBeenCalledWith({ fields: ['auth_password_policy'] });
			});

			it('refuses a password failing a slash-wrapped policy', async () => {
				checkPasswordPolicySpy.mockImplementationOnce(usersCheckPasswordPolicy);

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ auth_password_policy: '/^.{8,}$/' },
						{ scopedCacheFingerprints: [] },
					));

				const opts: MutationOptions = {};

				await service.createMany([{
					emails: [{ address: 'ada@example.com' }],
					password: 'short',
				}], opts);

				expect(opts.preMutationError).toStrictEqual(new FailedValidationError(
					joiValidationErrorItemToErrorExtensions({
						message: `Provided password doesn't match password policy`,
						path: ['password'],
						type: 'custom.pattern.base',
						context: { value: 'short' },
					}),
				));
			});

			it('accepts a password matching a slash-wrapped policy', async () => {
				checkPasswordPolicySpy.mockImplementationOnce(usersCheckPasswordPolicy);

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ auth_password_policy: '/^.{8,}$/' },
						{ scopedCacheFingerprints: [] },
					));

				const opts: MutationOptions = {};

				await service.createMany([{
					emails: [{ address: 'ada@example.com' }],
					password: 'long-enough',
				}], opts);

				expect(opts.preMutationError).toBe(undefined);
			});

			it('accepts a password matching a bare policy', async () => {
				checkPasswordPolicySpy.mockImplementationOnce(usersCheckPasswordPolicy);

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ auth_password_policy: '^.{8,}$' },
						{ scopedCacheFingerprints: [] },
					));

				const opts: MutationOptions = {};

				await service.createMany([{
					emails: [{ address: 'ada@example.com' }],
					password: 'long-enough',
				}], opts);

				expect(opts.preMutationError).toBe(undefined);
			});
		});

		describe('user sessions', () => {
			it('deletes every session of the deleted users', async () => {
				clearUserSessionsSpy.mockImplementationOnce(usersClearUserSessions);
				tracker.on.select('directus_comments').response([]);
				tracker.on.select('directus_notifications').response([]);
				tracker.on.select('directus_versions').response([]);
				tracker.on.delete('directus_sessions').response(1);

				await service.deleteMany(['user-id-41']);

				expect(tracker.history.delete[0]?.bindings)
					.toStrictEqual(['user-id-41']);
			});

			it('keeps the caller\'s own session when it changes a password', async () => {
				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);
				clearUserSessionsSpy.mockImplementationOnce(usersClearUserSessions);

				tracker.on.select('directus_users').response([
					{ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000044' },
				]);

				tracker.on.update('directus_users').response(1);
				tracker.on.delete('directus_sessions').response(1);

				await new UsersService({
					knex: db,
					schema,
					accountability: {
						admin: true,
						session: 'session-token-1',
					} as Accountability,
				}).updateBatch([{
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000044',
					password: 'new-password',
				}], { onRequireUserIntegrityCheck: vi.fn() });

				expect(tracker.history.delete[0]?.bindings).toStrictEqual([
					'8e2b4c10-5d3a-4f6e-9a7b-000000000044',
					'session-token-1',
				]);
			});
		});

		describe('deleteMany without a caller integrity hook', () => {
			it('keeps the last admin refusal for the mutation', async () => {
				const lastAdminError = new Error('last admin');

				vi.mocked(validateRemainingAdminUsers)
					.mockRejectedValueOnce(lastAdminError);

				tracker.on.update('directus_comments').response(0);
				tracker.on.update('directus_notifications').response(0);
				tracker.on.update('directus_versions').response(0);
				const opts: MutationOptions = {};

				await service.deleteMany(['user-id-45'], opts);

				expect(opts.preMutationError).toBe(lastAdminError);
			});

			it('keeps the references to a last admin its refusal keeps', async () => {
				vi.mocked(validateRemainingAdminUsers)
					.mockRejectedValueOnce(new Error('last admin'));

				await service.deleteMany(['user-id-46']);

				expect(tracker.history.update).toEqual([]);
			});
		});

		describe('deleteMany action hooks', () => {
			it('fires users.delete once the delete has committed', async () => {
				vi.mocked(ItemsService.prototype.deleteMany)
					.mockImplementationOnce(itemsDeleteMany);

				const emittedActions: unknown[] = [];

				vi.spyOn(emitter, 'emitAction').mockImplementation(async (event) => {
					emittedActions.push([
						event,
						tracker.history.transactions.map((trx) => trx.state),
					]);
				});

				tracker.on.select('directus_comments').response([]);
				tracker.on.select('directus_notifications').response([]);
				tracker.on.select('directus_versions').response([]);
				tracker.on.select('directus_users').response([]);
				tracker.on.delete('directus_users').response(1);

				await service.deleteMany(['8e2b4c10-5d3a-4f6e-9a7b-000000000047']);

				expect(emittedActions).toEqual([['users.delete', ['committed']]]);
			});
		});

		describe('deleteMany retried', () => {
			it('fires only the action of the attempt that committed', async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

				const emitActionSpy = vi
					.spyOn(emitter, 'emitAction')
					.mockResolvedValue(undefined);

				vi.mocked(ItemsService.prototype.deleteMany)
					.mockImplementationOnce(async (_keys, opts) => {
						opts!.bypassEmitAction!({ event: 'aborted attempt' } as any);

						throw Object.assign(new Error('database is locked'), {
							code: 'SQLITE_BUSY',
						});
					})
					.mockImplementationOnce(async (keys, opts) => {
						opts!.bypassEmitAction!({ event: 'committed attempt' } as any);

						return keys;
					});

				tracker.on.select('directus_comments').response([]);
				tracker.on.select('directus_notifications').response([]);
				tracker.on.select('directus_versions').response([]);

				await service.deleteMany(['8e2b4c10-5d3a-4f6e-9a7b-000000000048']);

				vi.mocked(getDatabaseClient).mockReturnValue('postgres');

				expect(emitActionSpy).toHaveBeenCalledOnce();

				expect(emitActionSpy)
					.toHaveBeenCalledWith('committed attempt', undefined, undefined);
			});
		});

		describe('requestPasswordReset attempts (312 A)', () => {
			it('spends a count of its own for the account', async () => {
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						email: 'ada@example.com',
						emailContact: true,
						emailVerified: true,
					});

				tracker.on.select('"directus_user_emails"').response([]);
				tracker.on.select('"directus_user_identities"').response([]);

				await service.requestPasswordReset('ada@example.com', null);

				expect(vi.mocked(spendAccountAttempt).mock.calls).toStrictEqual([
					[{ knex: db, schema }, 'password-reset', 'user-ada'],
				]);

				expect(vi.mocked(MailService.prototype.send)).toHaveBeenCalledOnce();
			});

			it('mails nothing past the count, as late as an unknown address', async () => {
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						email: 'ada@example.com',
						emailContact: true,
						emailVerified: true,
					});

				const spentAttempts = new HitRateLimitError({
					limit: 1,
					reset: new Date(1_764_464_400_000),
				});

				vi.mocked(spendAccountAttempt).mockRejectedValueOnce(spentAttempts);

				await expect(service.requestPasswordReset('ada@example.com', null))
					.rejects.toBe(spentAttempts);

				expect(vi.mocked(stall)).toHaveBeenCalledOnce();

				expect(vi.mocked(MailService.prototype.send)).not.toHaveBeenCalled();
			});
		});

		describe('requestPasswordReset by email', () => {
			it('refuses an address whose account row is gone', async () => {
				tracker.on.select('"directus_user_emails"').response({
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000061',
					user: '8e2b4c10-5d3a-4f6e-9a7b-000000000060',
					address: 'gone@example.com',
				});

				tracker.on.select('"directus_users"').response(undefined);

				await expect(service.requestPasswordReset('Gone@example.com', null))
					.rejects.toStrictEqual(new ForbiddenError({ reason: 'Inactive user' }));

				expect(tracker.history.select).toMatchObject([
					{
						sql: oneLine`
							select * from "directus_user_emails"
							where LOWER("address") = LOWER(?) limit ?
						`,
						bindings: ['Gone@example.com', 1],
					},
					{
						sql: oneLine`
							select "id", "role", "status", "password", "language"
							from "directus_users" where "id" = ? limit ?
						`,
						bindings: ['8e2b4c10-5d3a-4f6e-9a7b-000000000060', 1],
					},
				]);
			});

			it('refuses an address no account holds', async () => {
				tracker.on.select('"directus_user_emails"').response(undefined);

				await expect(service.requestPasswordReset('free@example.com', null))
					.rejects.toStrictEqual(new ForbiddenError({ reason: 'Inactive user' }));

				expect(vi.mocked(stall).mock.calls.length).toBe(1);
			});

			it('refuses a reset url off the allow list', async () => {
				await expect(service.requestPasswordReset(
					'ada@example.com',
					'https://evil.example.com/reset',
				)).rejects.toStrictEqual(new InvalidPayloadError({
					reason: 'URL "https://evil.example.com/reset" can\'t be used to'
						+ ' reset passwords',
				}));
			});
		});

		describe('mail links', () => {
			it('invites to an allowed url and logs a mail that fails', async () => {
				vi.spyOn(UsersService.prototype as any, 'inviteUrl')
					.mockImplementationOnce(usersInviteUrl);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce(undefined);

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('invite-token' as any);
				const mailError = new Error('SMTP down');

				const sendMail = vi.mocked(MailService.prototype.send)
					.mockRejectedValueOnce(mailError);

				const logError = vi.spyOn(useLogger(), 'error').mockReturnValue();
				onTestFinished(() => logError.mockRestore());

				await service.inviteUser(
					'ada@example.com',
					'invite-role',
					'https://app.example.com/invite',
				);

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					template: {
						name: 'user-invitation',
						language: 'en',
						data: {
							url: 'https://app.example.com/invite?token=invite-token',
							email: 'ada@example.com',
						},
						codedSubject: 'You\'ve been invited',
					},
				});

				await vi.waitFor(() => {
					expect(logError).toHaveBeenCalledWith(
						mailError,
						'Could not send user invitation mail',
					);
				});
			});

			it('invites to USER_ACCEPT_INVITE_URL when no url is given', async () => {
				vi.spyOn(UsersService.prototype as any, 'inviteUrl')
					.mockImplementationOnce(usersInviteUrl);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce(undefined);

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('invite-token' as any);
				const sendMail = vi.mocked(MailService.prototype.send);

				await service.inviteUser('ada@example.com', 'invite-role', null, 'Join');

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					subject: 'Join',
					template: {
						name: 'user-invitation',
						language: 'en',
						data: {
							url: 'https://front.example.com/accept-invite'
								+ '?token=invite-token',
							email: 'ada@example.com',
						},
						codedSubject: 'You\'ve been invited',
					},
				});
			});

			it('refuses a registration verification url off the allow list', async () => {
				await expect(service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
					verification_url: 'https://evil.example.com/verify',
				})).rejects.toStrictEqual(new InvalidPayloadError({
					reason: 'URL "https://evil.example.com/verify" can\'t be used'
						+ ' to verify registered users',
				}));
			});

			it('mails the verification to an allowed url and logs a failure', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
						public_registration_role: 'role-id-1',
					}, { scopedCacheFingerprints: [] }));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce(undefined);

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('verify-token' as any);
				const mailError = new Error('SMTP down');

				const sendMail = vi.mocked(MailService.prototype.send)
					.mockRejectedValueOnce(mailError);

				const logError = vi.spyOn(useLogger(), 'error').mockReturnValue();
				onTestFinished(() => logError.mockRestore());

				await service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
					first_name: 'Ada',
					verification_url: 'https://app.example.com/verify',
				});

				expect(superCreateOneSpy).toHaveBeenCalledWith(
					{
						emails: [{
							address: 'ada@example.com',
							contact: true,
						}],
						password: 'new-password',
						role: 'role-id-1',
						status: 'unverified',
						first_name: 'Ada',
						last_name: null,
					},
					{ bypassEmitAction: expect.any(Function) },
				);

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					template: {
						name: 'user-registration',
						language: 'en',
						data: {
							url: 'https://app.example.com/verify?token=verify-token',
							email: 'ada@example.com',
							first_name: 'Ada',
							last_name: null,
						},
						codedSubject: 'Verify your email address',
					},
				});

				await vi.waitFor(() => {
					expect(logError).toHaveBeenCalledWith(
						mailError,
						'Could not send email verification mail',
					);
				});
			});

			it(oneLine`
				mails USER_VERIFY_EMAIL_URL as the
				verification with no url given
			`, async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({ id: 'user-id-46', status: 'unverified' });

				vi.useFakeTimers({ now: 1_764_460_800_123, toFake: ['Date'] });

				onTestFinished(() => {
					vi.useRealTimers();
				});

				const signToken = vi.spyOn(jwt, 'sign')
					.mockReturnValueOnce('verify-token' as any);

				const sendMail = vi.mocked(MailService.prototype.send);

				await service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
				});

				expect(superCreateOneSpy).not.toHaveBeenCalled();

				expect(signToken.mock.calls).toStrictEqual([[
					{
						user: 'user-id-46',
						address: 'ada@example.com',
						flow: 'sign-up',
						scope: 'email-verification',
						iat: 1_764_460_800.123,
					},
					'test-secret-of-32-characters-long',
					{ expiresIn: '7d', issuer: 'directus' },
				]]);

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					template: {
						name: 'user-registration',
						language: 'en',
						data: {
							url: 'https://front.example.com/verify-email'
								+ '?token=verify-token',
							email: 'ada@example.com',
							first_name: null,
							last_name: null,
						},
						codedSubject: 'Verify your email address',
					},
				});
			});

			it('mails a reset link to an allowed url and logs a failure', async () => {
				tracker.on.select('select "id", "address", "contact"').response([]);
				tracker.on.select('select "kind", "email"').response([]);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-47',
						status: 'active',
						email: 'ada@example.com',
						emailVerified: true,
						emailContact: true,
						password: 'hashed',
					});

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);
				const mailError = new Error('SMTP down');

				const sendMail = vi.mocked(MailService.prototype.send)
					.mockRejectedValueOnce(mailError);

				const logError = vi.spyOn(useLogger(), 'error').mockReturnValue();
				onTestFinished(() => logError.mockRestore());

				await service.requestPasswordReset(
					'ada@example.com',
					'https://app.example.com/reset',
					'Reset it',
				);

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					subject: 'Reset it',
					template: {
						name: 'password-reset',
						language: 'en',
						data: {
							url: 'https://app.example.com/reset?token=reset-token',
							email: 'ada@example.com',
						},
						codedSubject: 'Password Reset Request',
					},
				});

				await vi.waitFor(() => {
					expect(logError).toHaveBeenCalledWith(
						mailError,
						'Could not send password reset mail',
					);
				});
			});

			it(oneLine`
				mails a reset link to
				USER_RESET_PASSWORD_URL when no url is given
			`, async () => {
				tracker.on.select('select "id", "address", "contact"').response([]);
				tracker.on.select('select "kind", "email"').response([]);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-48',
						status: 'active',
						email: 'ada@example.com',
						emailVerified: true,
						emailContact: true,
						password: 'hashed',
					});

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);
				const sendMail = vi.mocked(MailService.prototype.send);

				await service.requestPasswordReset('ada@example.com', null);

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					template: {
						name: 'password-reset',
						language: 'en',
						data: {
							url: 'https://front.example.com/reset-password'
								+ '?token=reset-token',
							email: 'ada@example.com',
						},
						codedSubject: 'Password Reset Request',
					},
				});
			});

			it(oneLine`
				takes USER_RESET_PASSWORD_URL off the allow
				list as a reset url
			`, async () => {
				tracker.on.select('select "id", "address", "contact"').response([]);
				tracker.on.select('select "kind", "email"').response([]);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-49',
						status: 'active',
						email: 'ada@example.com',
						emailVerified: true,
						emailContact: true,
						password: 'hashed',
					});

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);
				const sendMail = vi.mocked(MailService.prototype.send);

				await service.requestPasswordReset(
					'ada@example.com',
					'https://front.example.com/reset-password',
				);

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					template: {
						name: 'password-reset',
						language: 'en',
						data: {
							url: 'https://front.example.com/reset-password'
								+ '?token=reset-token',
							email: 'ada@example.com',
						},
						codedSubject: 'Password Reset Request',
					},
				});
			});

			it(oneLine`
				takes USER_ACCEPT_INVITE_URL off the allow
				list as an invite url
			`, async () => {
				vi.spyOn(UsersService.prototype as any, 'inviteUrl')
					.mockImplementationOnce(usersInviteUrl);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce(undefined);

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('invite-token' as any);
				const sendMail = vi.mocked(MailService.prototype.send);

				await service.inviteUser(
					'ada@example.com',
					'invite-role',
					'https://front.example.com/accept-invite',
				);

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					template: {
						name: 'user-invitation',
						language: 'en',
						data: {
							url: 'https://front.example.com/accept-invite'
								+ '?token=invite-token',
							email: 'ada@example.com',
						},
						codedSubject: 'You\'ve been invited',
					},
				});
			});

			it(oneLine`
				takes USER_VERIFY_EMAIL_URL off the allow
				list as a verification url
			`, async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
						public_registration_role: 'role-id-1',
					}, { scopedCacheFingerprints: [] }));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce(undefined);

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('verify-token' as any);
				const sendMail = vi.mocked(MailService.prototype.send);

				await service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
					verification_url: 'https://front.example.com/verify-email',
				});

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					template: {
						name: 'user-registration',
						language: 'en',
						data: {
							url: 'https://front.example.com/verify-email'
								+ '?token=verify-token',
							email: 'ada@example.com',
							first_name: null,
							last_name: null,
						},
						codedSubject: 'Verify your email address',
					},
				});
			});
		});

		describe('resetPassword as admin', () => {
			it('updates as an admin built from the default accountability', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: '8e2b4c10-5d3a-4f6e-9a7b-000000000049',
						status: 'active',
						password: 'hashed',
						emailVerified: true,
						emailContact: true,
					});

				tracker.on.select('directus_users')
					.response({ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000049' });

				await service.resetPassword('reset-token', 'new-password');

				expect(superUpdateGroupsSpy.mock.contexts[0]).toMatchObject({
					accountability: {
						role: null,
						user: null,
						roles: [],
						admin: true,
						app: false,
						ip: null,
					},
				});
			});

			it('updates as an admin built from the caller', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: '8e2b4c10-5d3a-4f6e-9a7b-000000000050',
						status: 'active',
						password: 'hashed',
						emailVerified: true,
						emailContact: true,
					});

				tracker.on.select('directus_users')
					.response({ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000050' });

				await new UsersService({
					knex: db,
					schema,
					accountability: {
						role: null,
						user: null,
						roles: [],
						admin: false,
						app: false,
						ip: '10.0.0.2',
					},
				}).resetPassword('reset-token', 'new-password');

				expect(superUpdateGroupsSpy.mock.contexts[0]).toMatchObject({
					accountability: {
						role: null,
						user: null,
						roles: [],
						admin: true,
						app: false,
						ip: '10.0.0.2',
					},
				});
			});
		});

		describe('the other logins a reset token lists (327 B)', () => {
			it.each([
				{
					title: 'its other addresses, then its SSO identities',
					addressRows: [
						{ id: 'email-old', address: 'old@example.com', contact: false },
						{ id: 'email-vic', address: 'vic@example.com', contact: true },
					],
					identityRows: [
						{ kind: 'google', email: 'email-vic' },
						{ kind: 'email', email: null },
						{ kind: 'github', email: null },
					],
					otherLogins: {
						otherLogins: [
							{ address: 'old@example.com' },
							{ provider: 'Google', address: 'vic@example.com' },
							{ provider: 'GitHub' },
						],
					},
				},
				{
					title: 'nothing without any',
					addressRows: [
						{ id: 'email-vic', address: 'vic@example.com', contact: true },
					],
					identityRows: [],
					otherLogins: {},
				},
			])('lists $title', async ({ addressRows, identityRows, otherLogins }) => {
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-vic',
						status: 'active',
						password: 'hashed',
						email: 'vic@example.com',
						emailVerified: true,
						emailContact: true,
					});

				tracker.on.select('select "id", "address", "contact"')
					.response(addressRows);

				tracker.on.select('select "kind", "email"').response(identityRows);

				const signToken = vi.spyOn(jwt, 'sign')
					.mockReturnValueOnce('reset-token' as any);

				await service.requestPasswordReset('vic@example.com', null);

				expect(signToken.mock.calls).toStrictEqual([[
					{
						email: 'vic@example.com',
						scope: 'password-reset',
						hash: '48fb3dd3',
						...otherLogins,
					},
					'test-secret-of-32-characters-long',
					{ expiresIn: '1d', issuer: 'directus' },
				]]);
			});

			it('lists nothing for an unverified contact address', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ public_registration: false },
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-vic',
						status: 'active',
						password: 'hashed',
						email: 'vic@example.com',
						emailVerified: false,
						emailContact: true,
					});

				tracker.on.select('select "id", "address", "contact"').response([
					{ id: 'email-old', address: 'old@example.com', contact: false },
				]);

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });

				const signToken = vi.spyOn(jwt, 'sign')
					.mockReturnValueOnce('reset-token' as any);

				await service.requestPasswordReset('vic@example.com', null);

				expect(signToken.mock.calls).toStrictEqual([[
					{
						email: 'vic@example.com',
						scope: 'password-reset',
						hash: '48fb3dd3',
					},
					'test-secret-of-32-characters-long',
					{ expiresIn: '1d', issuer: 'directus' },
				]]);
			});
		});

		describe('a reset typed with a secondary address (310 A)', () => {
			it('mails the contact address only, the typed one verified', async () => {
				tracker.on.select('select "id", "address", "contact"').response([]);
				tracker.on.select('select "kind", "email"').response([]);

				tracker.on.select('where LOWER("address") = LOWER(?)').response({
					id: 'email-evil',
					user: 'user-vic',
					address: 'evil@example.com',
					contact: false,
				});

				tracker.on.select('where "user" = ? and "contact" = ?').response({
					id: 'email-vic',
					user: 'user-vic',
					address: 'vic@example.com',
					contact: true,
				});

				tracker.on.select('select "id", "role"').response({
					id: 'user-vic',
					role: null,
					status: 'active',
					password: 'hashed',
				});

				tracker.on.select('"directus_user_identities"')
					.response({ id: 'identity-proof' });

				const signToken = vi.spyOn(jwt, 'sign')
					.mockReturnValueOnce('reset-token' as any);

				await service.requestPasswordReset('evil@example.com', null);

				expect(signToken.mock.calls).toStrictEqual([[
					{
						email: 'vic@example.com',
						scope: 'password-reset',
						hash: '48fb3dd3',
					},
					'test-secret-of-32-characters-long',
					{ expiresIn: '1d', issuer: 'directus' },
				]]);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'vic@example.com',
					template: {
						name: 'password-reset',
						language: 'en',
						data: {
							url: 'https://front.example.com/reset-password'
								+ '?token=reset-token',
							email: 'vic@example.com',
						},
						codedSubject: 'Password Reset Request',
					},
				}]]);

				expect(vi.mocked(stall).mock.calls.length).toBe(1);
			});

			it.each([
				{
					publicRegistration: true,
					acceptLanguage: 'en-US',
					typedAddressMails: [{
						to: 'evil@example.com',
						template: {
							name: 'password-reset-new-account',
							language: 'en',
							data: {
								url: 'https://front.example.com/reset-password'
									+ '?proof=proof-token',
								email: 'evil@example.com',
							},
							codedSubject: 'Open a new account',
						},
					}],
					resetSubject: 'Password Reset Request',
					mailLanguage: 'en',
				},
				{
					publicRegistration: true,
					acceptLanguage: 'fr-FR',
					typedAddressMails: [{
						to: 'evil@example.com',
						template: {
							name: 'password-reset-new-account',
							language: 'fr',
							data: {
								url: 'https://front.example.com/reset-password'
									+ '?proof=proof-token',
								email: 'evil@example.com',
							},
							codedSubject: 'Ouvrir un nouveau compte',
						},
					}],
					resetSubject: 'Demande de réinitialisation du mot de passe',
					mailLanguage: 'fr',
				},
				{
					publicRegistration: false,
					acceptLanguage: 'en-US',
					typedAddressMails: [],
					resetSubject: 'Password Reset Request',
					mailLanguage: 'en',
				},
			])(oneLine`
				mails the typed address never verified a new account without a reset,
				registration open $publicRegistration, in $mailLanguage
			`, async ({
				publicRegistration,
				acceptLanguage,
				typedAddressMails,
				resetSubject,
				mailLanguage,
			}) => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ public_registration: publicRegistration },
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-vic',
						status: 'active',
						password: 'hashed',
						email: 'evil@example.com',
						emailVerified: false,
						emailContact: false,
					});

				tracker.on.select('select "id", "address", "contact"').response([]);

				tracker.on.select('"directus_user_emails"').response({
					id: 'email-vic',
					user: 'user-vic',
					address: 'vic@example.com',
					contact: true,
				});

				tracker.on.select('select "kind"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });

				tracker.on.select('"directus_user_identities"')
					.response({ id: 'identity-proof' });

				const signToken = vi.spyOn(jwt, 'sign')
					.mockImplementation((claims: any) => {
						return claims.scope === 'address-proof'
							? 'proof-token' as any
							: 'reset-token' as any;
					});

				onTestFinished(() => signToken.mockRestore());

				await requestStore.run(
					{
						acceptLanguage,
						scopedCachePurged: { purged: [], queuedPurges: [] },
					},
					() => service.requestPasswordReset('evil@example.com', null),
				);

				expect(vi.mocked(MailService.prototype.send).mock.calls.flat())
					.toStrictEqual([
						...typedAddressMails,
						{
							to: 'vic@example.com',
							template: {
								name: 'password-reset',
								language: mailLanguage,
								data: {
									url: 'https://front.example.com/reset-password'
										+ '?token=reset-token',
									email: 'vic@example.com',
								},
								codedSubject: resetSubject,
							},
						},
					]);
			});

			it('logs a new-account mail that fails', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ public_registration: true },
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-vic',
						status: 'active',
						password: 'hashed',
						email: 'evil@example.com',
						emailVerified: false,
						emailContact: false,
					});

				tracker.on.select('select "id", "address", "contact"').response([]);

				tracker.on.select('"directus_user_emails"').response({
					id: 'email-vic',
					user: 'user-vic',
					address: 'vic@example.com',
					contact: true,
				});

				tracker.on.select('select "kind"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });

				tracker.on.select('"directus_user_identities"')
					.response({ id: 'identity-proof' });

				vi.spyOn(jwt, 'sign')
					.mockReturnValueOnce('proof-token' as any)
					.mockReturnValueOnce('reset-token' as any);

				const mailError = new Error('SMTP down');
				vi.mocked(MailService.prototype.send).mockRejectedValueOnce(mailError);
				const logError = vi.spyOn(useLogger(), 'error').mockReturnValue();
				onTestFinished(() => logError.mockRestore());

				await service.requestPasswordReset('evil@example.com', null);

				await vi.waitFor(() => {
					expect(logError).toHaveBeenCalledExactlyOnceWith(
						mailError,
						'Could not send new account mail',
					);
				});
			});

			it('refuses an account whose addresses hold no contact one', async () => {
				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-vic',
						status: 'active',
						password: 'hashed',
						email: 'evil@example.com',
						emailVerified: true,
						emailContact: false,
					});

				tracker.on.select('"directus_user_emails"').response(undefined);

				await expect(service.requestPasswordReset('evil@example.com', null))
					.rejects.toStrictEqual(new ForbiddenError({
						reason: 'The account has no contact address',
					}));

				expect(MailService.prototype.send).not.toHaveBeenCalled();
				expect(vi.mocked(stall).mock.calls.length).toBe(1);
			});

			it('refuses a token whose address is contact no more', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'evil@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-vic',
						status: 'active',
						password: 'hashed',
						email: 'evil@example.com',
						emailVerified: true,
						emailContact: false,
					});

				await expect(service.resetPassword('reset-token', 'new-password'))
					.rejects.toStrictEqual(new ForbiddenError({
						reason: 'Bad user credentials',
					}));

				expect(superUpdateGroupsSpy).not.toHaveBeenCalled();
			});
		});

		describe('a reset on an unverified address (point 1 A)', () => {
			it('mails its reset and a new account (187 A)', async () => {
				vi.useFakeTimers({ now: 1_764_460_800_123, toFake: ['Date'] });

				onTestFinished(() => {
					vi.useRealTimers();
				});

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ public_registration: true },
						{ scopedCacheFingerprints: [] },
					));

				tracker.on.select('"directus_user_emails"').response({
					id: 'email-ada',
					user: 'user-ada',
					address: 'ada@example.com',
					contact: true,
				});

				tracker.on.select('select "id", "role"').response({
					id: 'user-ada',
					role: null,
					status: 'active',
					password: 'hashed',
				});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });

				const signToken = vi.spyOn(jwt, 'sign')
					.mockReturnValueOnce('reset-token' as any)
					.mockReturnValueOnce('proof-token' as any);

				await service.requestPasswordReset('ada@example.com', null);

				expect(signToken.mock.calls).toStrictEqual([
					[
						{
							email: 'ada@example.com',
							scope: 'password-reset',
							hash: '48fb3dd3',
						},
						'test-secret-of-32-characters-long',
						{ expiresIn: '1d', issuer: 'directus' },
					],
					[
						{
							address: 'ada@example.com',
							providers: ['email'],
							canRegister: true,
							scope: 'address-proof',
						},
						'test-secret-of-32-characters-long',
						{ expiresIn: '1d', issuer: 'directus' },
					],
				]);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'ada@example.com',
					template: {
						name: 'password-reset-unverified',
						language: 'en',
						data: {
							url: 'https://front.example.com/reset-password'
								+ '?token=reset-token',
							email: 'ada@example.com',
							newAccountUrl: 'https://front.example.com/reset-password'
								+ '?proof=proof-token',
						},
						codedSubject: 'Password Reset Request',
					},
				}]]);
			});

			it.each([
				[{ public_registration: false }],
				[{
					public_registration: true,
					public_registration_email_filter: {
						email: { _ends_with: '@allowed.com' },
					},
				}],
			])('offers no new account with the settings %j (187 A)', async (
				registrationSettings,
			) => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						registrationSettings,
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: false,
						emailContact: true,
					});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });
				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);

				await service.requestPasswordReset('ada@example.com', null);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'ada@example.com',
					template: {
						name: 'password-reset-unverified',
						language: 'en',
						data: {
							url: 'https://front.example.com/reset-password'
								+ '?token=reset-token',
							email: 'ada@example.com',
							newAccountUrl: '',
						},
						codedSubject: 'Password Reset Request',
					},
				}]]);
			});

			it(oneLine`
				sends an account with another login to that login first, on the page
				asked (173.3 A)
			`, async () => {
				vi.useFakeTimers({ now: 1_764_460_800_123, toFake: ['Date'] });

				onTestFinished(() => {
					vi.useRealTimers();
				});

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ public_registration: true },
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: false,
						emailContact: true,
					});

				tracker.on.select('"directus_user_identities"')
					.response([{ kind: 'google' }, { kind: 'github' }]);

				tracker.on.select('select "password"').response({ password: 'hashed' });

				const signToken = vi.spyOn(jwt, 'sign')
					.mockReturnValueOnce('reset-token' as any)
					.mockReturnValueOnce('proof-token' as any)
					.mockReturnValueOnce('verify-token' as any);

				await service.requestPasswordReset(
					'ada@example.com',
					'https://app.example.com/reset',
				);

				expect(signToken.mock.calls.slice(1)).toStrictEqual([
					[
						{
							address: 'ada@example.com',
							providers: ['google', 'github', 'email'],
							canRegister: true,
							scope: 'address-proof',
						},
						'test-secret-of-32-characters-long',
						{ expiresIn: '1d', issuer: 'directus' },
					],
					[
						{
							user: 'user-ada',
							address: 'ada@example.com',
							flow: 'sign-up',
							scope: 'email-verification',
							iat: 1_764_460_800.123,
						},
						'test-secret-of-32-characters-long',
						{ expiresIn: '7d', issuer: 'directus' },
					],
				]);

				expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
					to: 'ada@example.com',
					template: {
						name: 'password-reset-login',
						language: 'en',
						data: {
							url: 'https://app.example.com/reset'
								+ '?verify=verify-token&token=reset-token',
							email: 'ada@example.com',
							newAccountUrl: 'https://app.example.com/reset'
								+ '?proof=proof-token',
							providers: 'Google or GitHub',
						},
						codedSubject: 'Password Reset Request',
					},
				}]]);
			});

			it('throws a settings read that fails, mailing nothing', async () => {
				const readError = new Error('connection lost');

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockRejectedValueOnce(readError);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: false,
						emailContact: true,
					});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });
				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);

				await expect(service.requestPasswordReset('ada@example.com', null))
					.rejects.toBe(readError);

				expect(MailService.prototype.send).not.toHaveBeenCalled();
			});

			it.each([
				[
					true,
					'This account also opens with Google. Log in with it to confirm the'
					+ ' account is yours, or open a new account with "ada@example.com".',
				],
				[
					false,
					'This account also opens with Google. Log in with it to confirm the'
					+ ' account is yours.',
				],
			])(oneLine`
				refuses the reset of an account that got another login since the mail,
				registration open %s (173.3 A)
			`, async (publicRegistration, refusalMessage) => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
				} as any);

				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ public_registration: publicRegistration },
						{ scopedCacheFingerprints: [] },
					));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-ada',
						status: 'active',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: false,
						emailContact: true,
					});

				tracker.on.select('"directus_user_identities"')
					.response([{ kind: 'google' }]);

				tracker.on.select('select "password"').response({ password: 'hashed' });

				const signToken = vi.spyOn(jwt, 'sign')
					.mockReturnValueOnce('proof-token' as any);

				const refusedReset = service.resetPassword('reset-token', 'new-password');

				await expect(refusedReset).rejects
					.toStrictEqual(new AddressOnOtherAccountError({
						address: 'ada@example.com',
						providers: ['google'],
						canRegister: publicRegistration,
						resetRefused: true,
						proof: 'proof-token',
					}));

				await expect(refusedReset).rejects
					.toHaveProperty('message', refusalMessage);

				expect(signToken.mock.calls).toStrictEqual([[
					{
						address: 'ada@example.com',
						providers: ['google'],
						canRegister: publicRegistration,
						scope: 'address-proof',
					},
					'test-secret-of-32-characters-long',
					{ expiresIn: '1d', issuer: 'directus' },
				]]);

				expect(superUpdateGroupsSpy).not.toHaveBeenCalled();
			});

			it('keeps a password off the policy for the update to refuse', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
				} as any);

				const policyError = new FailedValidationError(
					joiValidationErrorItemToErrorExtensions({
						message: `Provided password doesn't match password policy`,
						path: ['password'],
						type: 'custom.pattern.base',
						context: { value: 'short' },
					}),
				);

				checkPasswordPolicySpy.mockRejectedValueOnce(policyError);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: '8e2b4c10-5d3a-4f6e-9a7b-000000000084',
						status: 'active',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: true,
						emailContact: true,
					});

				superUpdateGroupsSpy.mockImplementationOnce(itemsUpdateGroups);

				await expect(service.resetPassword('reset-token', 'short'))
					.rejects.toBe(policyError);

				expect(superUpdateGroupsSpy.mock.calls.length).toBe(1);
			});

			it('marks the reset address verified with the password', async () => {
				vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

				onTestFinished(() => {
					vi.useRealTimers();
				});

				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: '8e2b4c10-5d3a-4f6e-9a7b-000000000082',
						status: 'active',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: false,
						emailContact: true,
					});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });

				tracker.on.select('"directus_user_emails"').response([]);

				tracker.on.select('directus_users')
					.response({ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000082' });

				const writtenInTransaction: boolean[] = [];

				superUpdateGroupsSpy.mockImplementation(async function (this: any) {
					writtenInTransaction.push(this.knex.isTransaction === true);

					return ['8e2b4c10-5d3a-4f6e-9a7b-000000000082'];
				});

				await new UsersService({
					knex: db,
					schema,
					accountability: { user: null, ip: '203.0.113.7' } as any,
				}).resetPassword('reset-token', 'new-password');

				expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([[
					{
						knex: expect.any(Function),
						schema,
						requester: {
							user: '8e2b4c10-5d3a-4f6e-9a7b-000000000082',
							ip: '203.0.113.7',
						},
						bypassEmitAction: expect.any(Function),
					},
					'8e2b4c10-5d3a-4f6e-9a7b-000000000082',
					'ada@example.com',
					'mail-link',
				]]);

				expect(vi.mocked(writeProvenAddress).mock.calls[0]![0])
					.toHaveProperty('knex.isTransaction', true);

				expect(writtenInTransaction).toStrictEqual([true, true]);
			});
		});

		describe('the other ways in of a reset account (325 A)', () => {
			it('removes those of an unverified contact address', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
				} as any);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: '8e2b4c10-5d3a-4f6e-9a7b-000000000325',
						status: 'active',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: false,
						emailContact: true,
					});

				tracker.on.select('"directus_user_identities"').response([]);
				tracker.on.select('select "password"').response({ password: 'hashed' });

				const deleteAddresses = vi
					.spyOn(UserEmailsService.prototype, 'deleteByQuery')
					.mockResolvedValueOnce(['email-squatter']);

				onTestFinished(() => deleteAddresses.mockRestore());

				await new UsersService({
					knex: db,
					schema,
					accountability: {
						user: '8e2b4c10-5d3a-4f6e-9a7b-000000000325',
						session: 'squatter-session',
						ip: '203.0.113.7',
					} as any,
				}).resetPassword('reset-token', 'new-password');

				expect(superUpdateGroupsSpy.mock.calls).toStrictEqual([
					[
						[{
							keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000325'],
							data: { password: 'new-password', status: 'active' },
						}],
						expect.any(Object),
					],
					[
						[{
							keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000325'],
							data: { token: null },
						}],
						expect.any(Object),
					],
				]);

				// The password's update keeps the sessions of the one it is given
				expect(superUpdateGroupsSpy.mock.contexts[0])
					.not.toHaveProperty('accountability.session');

				expect(deleteAddresses.mock.calls).toStrictEqual([[
					{
						filter: {
							user: { _eq: '8e2b4c10-5d3a-4f6e-9a7b-000000000325' },
							address: { _neq: 'ada@example.com' },
						},
						limit: -1,
					},
					{ bypassLimits: true, bypassEmitAction: expect.any(Function) },
				]]);

				expect(deleteAddresses.mock.contexts[0])
					.toHaveProperty('knex.isTransaction', true);

				expect(deleteAddresses.mock.contexts[0]).toMatchObject({
					accountability: null,
					requester: {
						user: '8e2b4c10-5d3a-4f6e-9a7b-000000000325',
						ip: '203.0.113.7',
					},
				});
			});

			it('keeps those of a verified contact address', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'password-reset',
					hash: '48fb3dd3',
					otherLogins: [{ address: 'old@example.com' }],
				} as any);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: '8e2b4c10-5d3a-4f6e-9a7b-000000000326',
						status: 'active',
						password: 'hashed',
						email: 'ada@example.com',
						emailVerified: true,
						emailContact: true,
					});

				const deleteAddresses = vi
					.spyOn(UserEmailsService.prototype, 'deleteByQuery');

				onTestFinished(() => deleteAddresses.mockRestore());

				await new UsersService({
					knex: db,
					schema,
					accountability: {
						user: '8e2b4c10-5d3a-4f6e-9a7b-000000000326',
						session: 'owner-session',
						ip: '203.0.113.7',
					} as any,
				}).resetPassword('reset-token', 'new-password');

				expect(superUpdateGroupsSpy.mock.calls).toStrictEqual([[
					[{
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000326'],
						data: { password: 'new-password', status: 'active' },
					}],
					expect.any(Object),
				]]);

				expect(superUpdateGroupsSpy.mock.contexts[0])
					.toHaveProperty('accountability.session', 'owner-session');

				expect(deleteAddresses).not.toHaveBeenCalled();
			});
		});

		describe('readAddressRegistrationOrRefuse', () => {
			it('opens to a proven address: email_verified true (81 C)', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
						public_registration_email_filter: {
							email_verified: { _eq: true },
						},
					}, { scopedCacheFingerprints: [] }));

				await expect(readAddressRegistrationOrRefuse(
					{ knex: db, schema },
					'ada@example.com',
					undefined,
				)).resolves.toStrictEqual({
					public_registration_role: null,
					public_registration_verify_email: true,
					public_registration_email_filter: {
						email_verified: { _eq: true },
					},
				});
			});

			it('refuses an address the filter leaves out', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_email_filter: {
							email: { _ends_with: '@allowed.com' },
						},
					}, { scopedCacheFingerprints: [] }));

				await expect(readAddressRegistrationOrRefuse(
					{ knex: db, schema },
					'ada@example.com',
					undefined,
				)).rejects.toStrictEqual(
					new ForbiddenError({ reason: 'Invalid payload' }),
				);
			});
		});

		describe('readPublicRegistrationOrRefuse (point 32 B)', () => {
			it.each([undefined, true])('opens with the setting on and the flag %s', async (
				providerFlag,
			) => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_role: 'role-id-1',
					}, { scopedCacheFingerprints: [] }));

				await expect(readPublicRegistrationOrRefuse(
					{ knex: db, schema },
					providerFlag,
				)).resolves.toStrictEqual({
					public_registration_role: 'role-id-1',
					public_registration_verify_email: false,
					public_registration_email_filter: null,
				});
			});

			it.each([
				[true, false],
				[false, true],
				[false, undefined],
				[null, true],
			])('stays closed with the setting %s and the flag %s', async (
				publicRegistration,
				providerFlag,
			) => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta(
						{ public_registration: publicRegistration },
						{ scopedCacheFingerprints: [] },
					));

				await expect(readPublicRegistrationOrRefuse(
					{ knex: db, schema },
					providerFlag,
				)).rejects.toStrictEqual(new ForbiddenError({
					reason: 'Public registration is disabled',
				}));
			});
		});
	});
});
