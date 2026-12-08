import { useEnv } from '@directus/env';
import {
	ForbiddenError,
	InvalidPayloadError,
	ReauthenticationRequiredError,
	RecordNotUniqueError,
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
import { transaction } from '../utils/transaction.js';
import { withMeta } from '../utils/read-meta.js';
import {
	ItemsService,
	MailService,
	UserIdentitiesService,
	UsersService,
} from './index.js';
import { SettingsService } from './settings.js';
import { readPublicRegistrationOrRefuse } from './users.js';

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
		REAUTHENTICATION_TTL: '5m',
	}),
}));

vi.mock('../permissions/modules/validate-remaining-admin/validate-remaining-admin-users.js');

vi.mock('../permissions/modules/validate-access/validate-access.js');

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
		c.field('verified').boolean();
		c.field('primary').boolean();
		c.field('date_created').timestamp();
		c.field('auth_data').json();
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
			.spyOn(UserIdentitiesService.prototype, 'checkUniqueEmails');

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

			it('leaves the address checks to the identities (point 11 A)', async () => {
				await service.createMany([{
					identities: [{ kind: 'email', value: 'test@example.com' }],
					password: 'testpassword',
				}]);

				expect(checkUniqueEmailsSpy).not.toBeCalled();

				expect(ItemsService.prototype.createMany).toHaveBeenCalledWith(
					[{
						identities: [
							{ kind: 'email', value: 'test@example.com', primary: true },
						],
						password: 'testpassword',
					}],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.UserLimits },
				);
			});

			it('creates an email identity with no password (point 14 B)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([
					{ identities: [{ kind: 'email', value: 'ann@example.com' }] },
				], opts);

				expect(opts.preMutationError).toBe(undefined);

				expect(ItemsService.prototype.createMany).toHaveBeenCalledWith(
					[{
						identities: [
							{ kind: 'email', value: 'ann@example.com', primary: true },
						],
					}],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.UserLimits },
				);
			});

			it('creates a user from a create-shaped identities payload', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					identities: {
						create: [{ kind: 'email', value: 'ada@example.com' }],
					},
					password: 'testpassword',
				}], opts);

				expect(opts.preMutationError).toBe(undefined);

				expect(ItemsService.prototype.createMany).toHaveBeenCalledWith(
					[{
						identities: {
							create: [
								{ kind: 'email', value: 'ada@example.com', primary: true },
							],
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
					identities: [{ kind: 'email', value: 'test@example.com' }],
					password: 'testpassword',
				}]);

				expect(checkPasswordPolicySpy).toBeCalledTimes(1);
			});

			it('checks an empty password against the policy', async () => {
				await service.createMany([{
					identities: [{ kind: 'email', value: 'test@example.com' }],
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
						identities: [{ kind: 'email', value: 'second@example.com' }],
						password: 'testpassword',
					},
				]);

				expect(checkPasswordPolicySpy).toHaveBeenCalledWith(['testpassword']);
			});

			it.each([
				['email', 'ada@example.com'],
				['provider', 'github'],
				['external_identifier', 'octocat'],
				['auth_data', '{"refreshToken":"rotated"}'],
			])('refuses the identity key %s, even from an admin', async (
				identityKey,
				identityValue,
			) => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { role: 'admin', admin: true } as Accountability,
				}).createMany(
					[{
						identities: [{ kind: 'email', value: 'ada@example.com' }],
						[identityKey]: identityValue,
					}],
					opts,
				);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: `Users have no "${identityKey}" field: write the identity`
						+ ' itself',
				}));
			});

			it('flags a single identity primary, whatever it sends (102 B)', async () => {
				await service.createMany([{
					identities: [{ kind: 'github', value: 'octocat', primary: false }],
				}]);

				expect(ItemsService.prototype.createMany).toHaveBeenCalledWith(
					[{
						identities: [{ kind: 'github', value: 'octocat', primary: true }],
					}],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.UserLimits },
				);
			});

			it('refuses several identities none flagged primary (102 B)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					identities: [
						{ kind: 'email', value: 'ada@example.com' },
						{ kind: 'github', value: 'octocat', primary: false },
					],
				}], opts);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'An account with several identities flags one of them'
						+ ' "primary"',
				}));
			});

			it('refuses several identities flagged primary (102 B)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					identities: {
						create: [
							{ kind: 'email', value: 'ada@example.com', primary: true },
							{ kind: 'github', value: 'octocat', primary: true },
						],
					},
				}], opts);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'An account flags only one of its identities "primary"',
				}));
			});

			it('passes several identities one flagged primary (102 B)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{
					identities: [
						{ kind: 'email', value: 'ada@example.com', primary: true },
						{ kind: 'github', value: 'octocat' },
					],
				}], opts);

				expect(opts.preMutationError).toBe(undefined);
			});

			it.each(['primary_email', 'primary_identifier'])(
				'refuses writing the computed %s',
				async (computedField) => {
					const opts: MutationOptions = {};

					await service.createMany([{
						identities: [{ kind: 'email', value: 'ada@example.com' }],
						[computedField]: 'ada@example.com',
					}], opts);

					expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
						reason: `"${computedField}" of "directus_users" is computed from`
							+ ' the identities: write the primary identity instead',
					}));
				},
			);

			it('refuses a user without an identity (point 23 A)', async () => {
				const opts: MutationOptions = {};

				await service.createMany([{ first_name: 'Ada' }], opts);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'A user needs an identity',
				}));
			});

			it('refuses an empty email through its identity (point 11 A)', async () => {
				const opts: MutationOptions = {};

				await new UserIdentitiesService({ knex: db, schema }).createMany(
					[{ user: 'user-id-1', kind: 'email', value: '' }],
					opts,
				);

				expect(opts.preMutationError?.message).toBe(oneLine`
					Validation failed for field "value". Value has to be a valid email
					address.
				`);
			});

			it.each([
				[['identity-id-4']],
				[[{ id: 'identity-id-4', kind: 'email', value: 'ada@example.com' }]],
			])('refuses a nested identity named by id, as %j (point 28 A)', async (
				nestedIdentities,
			) => {
				const opts: MutationOptions = {};

				await service.createMany(
					[{ identities: nestedIdentities, password: 'testpassword' }],
					opts,
				);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'A new identity takes "kind", "value", "primary",'
						+ ' "verified", "date_verified" and "user_verified" only',
				}));
			});

			it('refuses an unknown key on a created identity (point 28 A)', async () => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { admin: true } as Accountability,
				}).createMany(
					[{ identities: [{ kind: 'github', value: '12345', scope: 'openid' }] }],
					opts,
				);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'A new identity takes "kind", "value", "primary",'
						+ ' "verified", "date_verified" and "user_verified" only',
				}));
			});

			it(oneLine`
				lets an admin create an identity verified on a date, by a user
				(91 A')
			`, async () => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { admin: true } as Accountability,
				}).createMany([{
					identities: [{
						kind: 'email',
						value: 'ann@example.com',
						verified: true,
						date_verified: '2026-11-02T09:00:00.000Z',
						user_verified: 'user-admin',
					}],
				}], opts);

				expect(opts.preMutationError).toBe(undefined);
			});

			it('refuses a non-admin creating an identity (88 A\')', async () => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: {
						user: 'user-eve',
						role: 'staff',
						admin: false,
					} as Accountability,
				}).createMany([
					{ identities: [{ kind: 'email', value: 'ann@example.com' }] },
				], opts);

				expect(opts.preMutationError).toStrictEqual(new InvalidPayloadError({
					reason: 'Only the register, login and invite flows write an'
						+ ' identity',
				}));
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
					{
						identities: {
							create: [{ kind: 'email', value: 'test@example.com' }],
						},
					},
				);

				expect(checkUniqueEmailsSpy).not.toBeCalled();

				expect(superUpdateGroupsSpy).toHaveBeenCalledWith(
					[{
						data: {
							identities: {
								create: [{ kind: 'email', value: 'test@example.com' }],
							},
						},
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000009'],
					}],
					{},
				);
			});

			it.each([
				[{ update: [{ id: 'identity-id-1', value: 'new@example.com' }] }, `"value"`],
				[[{ id: 'identity-id-1', value: 'new@example.com' }], `"value"`],
				[{ update: [{ id: 'identity-id-1', kind: 'github' }] }, `"kind"`],
				[[{ id: 'identity-id-1', user: 'user-id-53' }], `"user"`],
			])('refuses a nested identity update of %j, naming %s', async (
				nestedIdentities,
				refusedKey,
			) => {
				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-52'],
					{ identities: nestedIdentities },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-52',
					new InvalidPayloadError({
						reason: `You can't change the ${refusedKey} value manually`,
					}),
				]]));
			});

			it('passes a nested identity update of its primary flag', async () => {
				tracker.on.select('directus_user_identities').response([
					{ id: 'identity-id-2', user: 'user-id-51' },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-51'],
					{ identities: [{ id: 'identity-id-2', primary: true }] },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
				expect(checkUniqueEmailsSpy).not.toBeCalled();
			});

			it('refuses a nested update\'s string primary (point 18 A)', async () => {
				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-54'],
					{ identities: [{ id: 'identity-id-3', primary: 'false' }] },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-54',
					new InvalidPayloadError({ reason: '"primary" must be a boolean' }),
				]]));
			});

			it('leaves a nested create\'s primary to its service (16 A)', async () => {
				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-54'],
					{
						identities: {
							create: [{ kind: 'github', value: '12345', primary: 'false' }],
						},
					},
					opts,
				);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
			});

			it.each([
				[['identity-id-5']],
				[[{ id: 'identity-id-5', primary: true }]],
				[{ update: [{ id: 'identity-id-5', primary: true }] }],
			])('refuses naming an identity of another user, as %j (point 28 A)', async (
				nestedIdentities,
			) => {
				tracker.on.select('directus_user_identities').response([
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

			it('refuses unflagging the account\'s primary identity (101 A)', async () => {
				tracker.on.select('directus_user_identities').response([
					{ id: 'identity-id-7', user: 'user-id-59', primary: true },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-59'],
					{ identities: { update: [{ id: 'identity-id-7', primary: false }] } },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-59',
					new InvalidPayloadError({
						reason: 'The identity "identity-id-7" is the account\'s primary'
							+ ' identity: flag another one primary instead',
					}),
				]]));
			});

			it('refuses two nested identities flagged primary (102 B)', async () => {
				tracker.on.select('directus_user_identities').response([
					{ id: 'identity-id-8', user: 'user-id-65', primary: false },
				]);

				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { admin: true } as Accountability,
				}).updateMany(
					['user-id-65'],
					{
						identities: {
							create: [{ kind: 'github', value: '12345', primary: true }],
							update: [{ id: 'identity-id-8', primary: true }],
						},
					},
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-65',
					new InvalidPayloadError({
						reason: 'An account flags only one of its identities "primary"',
					}),
				]]));
			});

			it.each(['primary_email', 'primary_identifier'])(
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
								+ ' from the identities: write the primary identity instead',
						}),
					]]));
				},
			);

			it('refuses naming one identity for several users (point 28 A)', async () => {
				tracker.on.select('directus_user_identities').response([
					{ id: 'identity-id-6', user: 'user-id-57' },
				]);

				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-57', 'user-id-58'],
					{ identities: ['identity-id-6'] },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([
					[
						'user-id-57',
						new ForbiddenError({
							reason: `The identity "identity-id-6" isn't one of the account's`,
						}),
					],
					[
						'user-id-58',
						new ForbiddenError({
							reason: `The identity "identity-id-6" isn't one of the account's`,
						}),
					],
				]));
			});

			it('leaves emptying the identities to their service (rule 16 A)', async () => {
				const opts: MutationOptions = {};

				await service.updateMany(['user-id-59'], { identities: [] }, opts);

				expect(opts.preMutationErrorsByKey).toBe(undefined);

				expect(tracker.history.select).toStrictEqual([]);
			});

			it('leaves deleting the last identity to its service (16 A)', async () => {
				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-60'],
					{ identities: { delete: ['identity-id-7'] } },
					opts,
				);

				expect(opts.preMutationErrorsByKey).toBe(undefined);
				expect(tracker.history.select).toStrictEqual([]);
			});

			it('refuses a nested create with an unknown key (point 28 A)', async () => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: { admin: true } as Accountability,
				}).updateMany(
					['user-id-62'],
					{
						identities: {
							create: [{ kind: 'github', value: '12345', user: 'user-id-63' }],
						},
					},
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-62',
					new InvalidPayloadError({
						reason: 'A new identity takes "kind", "value", "primary",'
							+ ' "verified", "date_verified" and "user_verified" only',
					}),
				]]));
			});

			it('refuses a non-admin nested identity create (88 A\')', async () => {
				const opts: MutationOptions = {};

				await new UsersService({
					knex: db,
					schema,
					accountability: {
						user: 'user-eve',
						role: 'staff',
						admin: false,
					} as Accountability,
				}).updateMany(
					['user-id-64'],
					{
						identities: {
							create: [{ kind: 'email', value: 'ann@example.com' }],
						},
					},
					opts,
				);

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
					'user-id-64',
					new InvalidPayloadError({
						reason: 'Only the register, login and invite flows write an'
							+ ' identity',
					}),
				]]));
			});

			it('should disallow updating multiple items to same email', async () => {
				const opts: MutationOptions = {};

				await service.updateMany(
					['user-id-10', 'user-id-11'],
					{
						identities: {
							create: [{ kind: 'email', value: 'test@example.com' }],
						},
					},
					opts,
				);

				expect(checkUniqueEmailsSpy).not.toHaveBeenCalled();

				expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([
					[
						'user-id-10',
						new RecordNotUniqueError({
							collection: 'directus_user_identities',
							field: 'value',
							value: null,
						}),
					],
					[
						'user-id-11',
						new RecordNotUniqueError({
							collection: 'directus_user_identities',
							field: 'value',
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
					['adds an identity', {
						identities: { create: [{ kind: 'email', value: 'a@x.test' }] },
					}],
					['removes an identity', {
						identities: { delete: ['identity-id-7'] },
					}],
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
						.response({ token: 'session-ada' });

					const opts: MutationOptions = {};

					await ownService.updateMany(
						['user-ada'],
						{ password: 'n3w-pass' },
						opts,
					);

					expect(opts.preMutationErrorsByKey).toBe(undefined);
				});

				it('leaves the primary flag unchecked', async () => {
					tracker.on.select('directus_user_identities').response([
						{ id: 'identity-id-7', user: 'user-ada', primary: false },
					]);

					const opts: MutationOptions = {};

					await ownService.updateMany(
						['user-ada'],
						{
							identities: {
								update: [{ id: 'identity-id-7', primary: true }],
							},
						},
						opts,
					);

					expect(opts.preMutationErrorsByKey).toBe(undefined);

					expect(tracker.history.select).toMatchObject([
						{
							sql: oneLine`
								select "id", "user", "primary" from "directus_user_identities"
								where "id" in (?)
							`,
						},
					]);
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
						'email',
						'provider',
						'external_identifier',
						'auth_data',
					])('%s', async (identityKey) => {
						const opts: MutationOptions = {};

						await service.updateMany(
							['user-id-14'],
							{ [identityKey]: 'test' },
							opts,
						);

						expect(opts.preMutationErrorsByKey).toStrictEqual(new Map([[
							'user-id-14',
							new InvalidPayloadError({
								reason: `Users have no "${identityKey}" field: write the`
									+ ' identity itself',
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
						identities: {
							create: [{ kind: 'email', value: 'first@example.com' }],
						},
					},
					{
						id: 'user-id-24',
						identities: {
							create: [{ kind: 'email', value: 'second@example.com' }],
						},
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
							reason: 'Users have no "email" field: write the identity itself',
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
						identities: [{
							kind: 'email',
							value: 'user@example.com',
							primary: true,
						}],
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
				identity under the inviter, past its permissions (88 invite A)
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
						identities: [{
							kind: 'email',
							value: 'ann@example.com',
							primary: true,
						}],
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
						emailIdentityId: '8e2b4c10-5d3a-4f6e-9a7b-0000000000b1',
					});

				const writtenInTransaction: boolean[] = [];

				superUpdateGroupsSpy.mockImplementation(async function (this: any) {
					writtenInTransaction.push(this.knex.isTransaction === true);

					return ['8e2b4c10-5d3a-4f6e-9a7b-0000000000b0'];
				});

				await service.acceptInvite('invite-token', 'new-password');

				expect(superUpdateGroupsSpy).toHaveBeenNthCalledWith(
					2,
					[{
						data: {
							verified: true,
							date_verified: new Date(1_764_460_800_000),
							user_verified: null,
						},
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-0000000000b1'],
					}],
					expect.anything(),
				);

				expect(writtenInTransaction).toStrictEqual([true, true]);
			});
		});

		describe('verifyRegistration', () => {
			it('should reject a token whose scope is not "pending-registration" (users.ts L551)', async () => {
				vi.mocked(verifyJWT).mockReturnValue({ email: 'user@example.com', scope: 'invite' } as any);

				const getUserByEmailSpy = vi.spyOn(UsersService.prototype as any, 'getUserByEmail');

				const promise = service.verifyRegistration('bad-token');

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Not a pending registration token');

				expect(getUserByEmailSpy).not.toBeCalled();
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
						emailIdentityId: '8e2b4c10-5d3a-4f6e-9a7b-000000000161',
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
			it('should reject when the target user is not active (users.ts L575)', async () => {
				tracker.on.select('directus_user_identities').response(undefined);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail').mockResolvedValueOnce({
					id: 'user-id-req-1',
					status: 'suspended',
				});

				const promise = service.requestPasswordReset('user@example.com', null);

				await expect(promise).rejects.toThrowError(ForbiddenError);
				await expect(promise).rejects.toThrowError('Inactive user');
			});

			it('mails an account without a password (point 16 A)', async () => {
				tracker.on.select('directus_user_identities').response(undefined);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-req-2',
						status: 'active',
						password: null,
						email: 'user@example.com',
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
					subject: 'Password Reset Request',
					template: {
						name: 'password-reset',
						data: {
							url: 'http://localhost:8055/admin/reset-password'
								+ '?token=reset-token',
							email: 'user@example.com',
						},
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

		describe('email uniqueness', () => {
			it('refuses two addresses differing by casing (point 11 A)', async () => {
				const opts: MutationOptions = {};

				await new UserIdentitiesService({ knex: db, schema }).createMany([
					{ user: 'user-id-1', kind: 'email', value: 'Ada@example.com' },
					{ user: 'user-id-2', kind: 'email', value: 'ada@example.com' },
				], opts);

				expect(opts.preMutationError?.message).toBe(oneLine`
					Value "[ada@example.com]" for field "value" in collection
					"directus_user_identities" has to be unique.
				`);
			});

			it('refuses an address another user holds (point 11 A)', async () => {
				tracker.on.select('directus_user_identities')
					.response([{ user: 'user-id-2', value: 'ada@example.com' }]);

				const opts: MutationOptions = {};

				await new UserIdentitiesService({ knex: db, schema }).createMany(
					[{ user: 'user-id-1', kind: 'email', value: 'Ada@Example.com' }],
					opts,
				);

				expect(opts.preMutationError?.message)
					.toBe('ada@example.com is already linked to another account.');

				expect(tracker.history.select[0]?.sql).toBe(oneLine`
					select "user", "value" from "directus_user_identities"
					where "kind" = ? and LOWER("value") IN (LOWER(?))
				`);

				expect(tracker.history.select[0]?.bindings)
					.toStrictEqual(['email', 'Ada@Example.com']);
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
					identities: [{ kind: 'email', value: 'ada@example.com' }],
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
					identities: [{ kind: 'email', value: 'ada@example.com' }],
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
					identities: [{ kind: 'email', value: 'ada@example.com' }],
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
					identities: [{ kind: 'email', value: 'ada@example.com' }],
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

		describe('requestPasswordReset by email', () => {
			it('refuses an identity whose account row is gone', async () => {
				tracker.on.select('directus_user_identities').response({
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000061',
					user: '8e2b4c10-5d3a-4f6e-9a7b-000000000060',
					kind: 'email',
					value: 'gone@example.com',
					verified: true,
				});

				tracker.on.select('directus_users').response(undefined);

				await expect(service.requestPasswordReset('gone@example.com', null))
					.rejects.toStrictEqual(new ForbiddenError({ reason: 'Inactive user' }));

				expect(tracker.history.select[1]?.bindings)
					.toStrictEqual(['8e2b4c10-5d3a-4f6e-9a7b-000000000060', 1]);
			});
		});

		describe('verifyRegistration by email', () => {
			it('activates the user and verifies the registered email', async () => {
				vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

				onTestFinished(() => {
					vi.useRealTimers();
				});

				vi.mocked(verifyJWT).mockReturnValue({
					email: 'Ada@Example.com',
					scope: 'pending-registration',
				} as any);

				tracker.on.select('directus_user_identities').response({
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000043',
					user: '8e2b4c10-5d3a-4f6e-9a7b-000000000042',
					kind: 'email',
					value: 'ada@example.com',
				});

				tracker.on.select('directus_users').response({
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000042',
					status: 'unverified',
				});

				await expect(service.verifyRegistration('verify-token'))
					.resolves.toBe('8e2b4c10-5d3a-4f6e-9a7b-000000000042');

				expect(tracker.history.select[0]?.bindings)
					.toStrictEqual(['email', 'Ada@Example.com', 1]);

				expect(tracker.history.select[1]?.bindings)
					.toStrictEqual(['8e2b4c10-5d3a-4f6e-9a7b-000000000042', 1]);

				expect(superUpdateGroupsSpy).toHaveBeenNthCalledWith(
					1,
					[{
						data: { status: 'active' },
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000042'],
					}],
					expect.anything(),
				);

				expect(superUpdateGroupsSpy).toHaveBeenNthCalledWith(
					2,
					[{
						data: {
							verified: true,
							date_verified: new Date(1_764_460_800_000),
							user_verified: null,
						},
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000043'],
					}],
					expect.anything(),
				);

				expect(superUpdateGroupsSpy).toHaveBeenCalledTimes(2);
			});

			it('verifies the registration in one transaction', async () => {
				vi.mocked(verifyJWT).mockReturnValue({
					email: 'ada@example.com',
					scope: 'pending-registration',
				} as any);

				tracker.on.select('directus_user_identities').response({
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000045',
					user: '8e2b4c10-5d3a-4f6e-9a7b-000000000044',
					kind: 'email',
					value: 'ada@example.com',
				});

				tracker.on.select('directus_users').response({
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000044',
					status: 'unverified',
				});

				const writtenInTransaction: boolean[] = [];

				superUpdateGroupsSpy.mockImplementation(async function (this: any) {
					writtenInTransaction.push(this.knex.isTransaction === true);

					return ['8e2b4c10-5d3a-4f6e-9a7b-000000000044'];
				});

				onTestFinished(() => {
					superUpdateGroupsSpy.mockResolvedValue(['user-id-2']);
				});

				await service.verifyRegistration('verify-token');

				expect(writtenInTransaction).toStrictEqual([true, true]);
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
					subject: 'You\'ve been invited',
					template: {
						name: 'user-invitation',
						data: {
							url: 'https://app.example.com/invite?token=invite-token',
							email: 'ada@example.com',
						},
					},
				});

				await vi.waitFor(() => {
					expect(logError).toHaveBeenCalledWith(
						mailError,
						'Could not send user invitation mail',
					);
				});
			});

			it('invites to the admin app when no url is given', async () => {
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
						data: {
							url: 'http://localhost:8055/admin/accept-invite'
								+ '?token=invite-token',
							email: 'ada@example.com',
						},
					},
				});
			});

			it('refuses an address an active account holds', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
					}, { scopedCacheFingerprints: [] }));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({ id: 'user-id-1', status: 'active' });

				await expect(service.registerUser({
					email: 'held@example.com',
					password: 'new-password',
				})).rejects.toStrictEqual(new RecordNotUniqueError({
					collection: 'directus_user_identities',
					field: 'value',
					value: null,
				}));

				expect(superCreateOneSpy).not.toHaveBeenCalled();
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
						identities: [{
							kind: 'email',
							value: 'ada@example.com',
							verified: false,
							primary: true,
						}],
						password: 'new-password',
						role: 'role-id-1',
						status: 'unverified',
						first_name: 'Ada',
						last_name: null,
					},
				);

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					subject: 'Verify your email address',
					template: {
						name: 'user-registration',
						data: {
							url: 'https://app.example.com/verify?token=verify-token',
							email: 'ada@example.com',
							first_name: 'Ada',
							last_name: null,
						},
					},
				});

				await vi.waitFor(() => {
					expect(logError).toHaveBeenCalledWith(
						mailError,
						'Could not send email verification mail',
					);
				});
			});

			it('mails the verification to the api when no url is given', async () => {
				vi.spyOn(SettingsService.prototype, 'readSingleton')
					.mockResolvedValueOnce(withMeta({
						public_registration: true,
						public_registration_verify_email: true,
					}, { scopedCacheFingerprints: [] }));

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({ id: 'user-id-46', status: 'unverified' });

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('verify-token' as any);
				const sendMail = vi.mocked(MailService.prototype.send);

				await service.registerUser({
					email: 'ada@example.com',
					password: 'new-password',
				});

				expect(superCreateOneSpy).not.toHaveBeenCalled();

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					subject: 'Verify your email address',
					template: {
						name: 'user-registration',
						data: {
							url: 'http://localhost:8055/users/register/verify-email'
								+ '?token=verify-token',
							email: 'ada@example.com',
							first_name: null,
							last_name: null,
						},
					},
				});
			});

			it('mails a reset link to an allowed url and logs a failure', async () => {
				tracker.on.select('directus_user_identities').response(undefined);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-47',
						status: 'active',
						email: 'ada@example.com',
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
						data: {
							url: 'https://app.example.com/reset?token=reset-token',
							email: 'ada@example.com',
						},
					},
				});

				await vi.waitFor(() => {
					expect(logError).toHaveBeenCalledWith(
						mailError,
						'Could not send password reset mail',
					);
				});
			});

			it('mails a reset link to the admin app when no url is given', async () => {
				tracker.on.select('directus_user_identities').response(undefined);

				vi.spyOn(UsersService.prototype as any, 'getUserByEmail')
					.mockResolvedValueOnce({
						id: 'user-id-48',
						status: 'active',
						email: 'ada@example.com',
						password: 'hashed',
					});

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);
				const sendMail = vi.mocked(MailService.prototype.send);

				await service.requestPasswordReset('ada@example.com', null);

				expect(sendMail).toHaveBeenCalledWith({
					to: 'ada@example.com',
					subject: 'Password Reset Request',
					template: {
						name: 'password-reset',
						data: {
							url: 'http://localhost:8055/admin/reset-password'
								+ '?token=reset-token',
							email: 'ada@example.com',
						},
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
						emailIdentityId: '8e2b4c10-5d3a-4f6e-9a7b-0000000000f8',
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
						emailIdentityId: '8e2b4c10-5d3a-4f6e-9a7b-0000000000f9',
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

		describe('a reset on an unverified address (point 1 A)', () => {
			it('mails the reset token to the unverified address', async () => {
				tracker.on.select('directus_user_identities').response({
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000081',
					user: '8e2b4c10-5d3a-4f6e-9a7b-000000000080',
					kind: 'email',
					value: 'ada@example.com',
					verified: false,
				});

				tracker.on.select('directus_users').response({
					id: '8e2b4c10-5d3a-4f6e-9a7b-000000000080',
					status: 'active',
					password: 'hashed',
				});

				vi.spyOn(jwt, 'sign').mockReturnValueOnce('reset-token' as any);

				await service.requestPasswordReset('ada@example.com', null);

				expect(MailService.prototype.send).toHaveBeenCalledWith({
					to: 'ada@example.com',
					subject: 'Password Reset Request',
					template: {
						name: 'password-reset',
						data: {
							url: 'http://localhost:8055/admin/reset-password?token=reset-token',
							email: 'ada@example.com',
						},
					},
				});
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
						emailIdentityId: '8e2b4c10-5d3a-4f6e-9a7b-000000000083',
					});

				tracker.on.select('directus_users')
					.response({ id: '8e2b4c10-5d3a-4f6e-9a7b-000000000082' });

				const writtenInTransaction: boolean[] = [];

				superUpdateGroupsSpy.mockImplementation(async function (this: any) {
					writtenInTransaction.push(this.knex.isTransaction === true);

					return ['8e2b4c10-5d3a-4f6e-9a7b-000000000082'];
				});

				await service.resetPassword('reset-token', 'new-password');

				expect(superUpdateGroupsSpy).toHaveBeenNthCalledWith(
					2,
					[{
						data: {
							verified: true,
							date_verified: new Date(1_764_460_800_000),
							user_verified: null,
						},
						keys: ['8e2b4c10-5d3a-4f6e-9a7b-000000000083'],
					}],
					expect.anything(),
				);

				expect(writtenInTransaction).toStrictEqual([true, true]);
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
