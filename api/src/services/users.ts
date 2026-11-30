import { useEnv } from '@directus/env';
import {
	ForbiddenError,
	HitRateLimitError,
	InvalidPayloadError,
	RecordNotUniqueError,
} from '@directus/errors';
import type {
	AbstractServiceOptions,
	ActionEventParams,
	Filter,
	Item,
	MutationOptions,
	PrimaryKey,
	RegisterUserInput,
	UpdateGroup,
	User,
} from '@directus/types';
import { UserIntegrityCheckFlag } from '@directus/types';
import { getSimpleHash, toArray, validatePayload } from '@directus/utils';
import { FailedValidationError, joiValidationErrorItemToErrorExtensions } from '@directus/validation';
import Joi from 'joi';
import type { Knex } from 'knex';
import jwt from 'jsonwebtoken';
import type { StringValue } from 'ms';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import {
	clearCachesAfterCommit,
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import getDatabase from '../database/index.js';
import emitter from '../emitter.js';
import { useLogger } from '../logger/index.js';
import { validateRemainingAdminUsers } from '../permissions/modules/validate-remaining-admin/validate-remaining-admin-users.js';
import { createDefaultAccountability } from '../permissions/utils/create-default-accountability.js';
import { createRateLimiter, RateLimiterRes } from '../rate-limiter.js';
import { getSecret } from '../utils/get-secret.js';
import isUrlAllowed from '../utils/is-url-allowed.js';
import { verifyJWT } from '../utils/jwt.js';
import { chunk, isEmpty } from '../utils/lodash-es-used.js';
import { stall } from '../utils/stall.js';
import { transactionHoldingActions } from '../utils/transaction-holding-actions.js';
import { Url } from '../utils/url.js';
import { ItemsService } from './items.js';
import {
	fetchIdentityByKindValue,
	IDENTITIES_COLLECTION,
	PASSWORD_IDENTITY_KIND,
} from '../auth/utils/user-identities.js';
import type { UserIdentity } from '../types/index.js';
import { transaction } from '../utils/transaction.js';
import { MailService } from './mail/index.js';
import { SettingsService } from './settings.js';

const env = useEnv();
const logger = useLogger();

/**
 * Point 20 A: a verification mail spends the account's login attempts, in the
 * `RATE_LIMITER_DURATION` window; a login's budget, never suspending.
 */
const verificationMailLimiter = createRateLimiter('RATE_LIMITER', {
	keyPrefix: 'identity-verification',
});

// Bounds the bind parameters of one update and the rows one cache snapshot holds.
const UNLINK_CHUNK_SIZE = 10_000;

/** The keys `directus_users` held before identities: written as identities now */
const IDENTITY_PAYLOAD_KEYS = [
	'email',
	'provider',
	'external_identifier',
	'auth_data',
] as const;

/** The only key of an identity its owner writes after it is added */
const PATCHABLE_IDENTITY_KEYS = ['primary'];

/** Point 28 A: the keys a users payload may send for an identity it creates */
const CREATABLE_IDENTITY_KEYS = ['kind', 'value', 'primary', 'verified'];

const UNCREATABLE_IDENTITY_REASON = 'A new identity takes "kind", "value",'
	+ ' "primary" and "verified" only';

type NestedIdentities = {
	created: Partial<UserIdentity>[];
	updated: Partial<UserIdentity>[];
	deleted: PrimaryKey[];
	/** The existing rows the payload names, by id: each is linked to the user */
	namedIds: PrimaryKey[];
	/** An empty array deselects, so deletes, every identity of the user */
	emptied: boolean;
};

/**
 * The identity rows a users payload writes nested, in either o2m shape: an
 * array (a row with an `id` is updated) or `{ create, update, delete }`.
 */
function toNestedIdentities(data: Partial<Item>): NestedIdentities {
	const nestedPayload = data['identities'];

	if (Array.isArray(nestedPayload)) {
		const identityRows = nestedPayload.filter((identityRow) => {
			return identityRow !== null && typeof identityRow === 'object';
		});

		const updatedRows = identityRows.filter((identityRow) => 'id' in identityRow);

		const keptIds = nestedPayload.filter((identityRow) => {
			return typeof identityRow === 'string' || typeof identityRow === 'number';
		});

		return {
			created: identityRows.filter((identityRow) => !('id' in identityRow)),
			updated: updatedRows,
			deleted: [],
			namedIds: [...keptIds, ...updatedRows.map((identityRow) => identityRow.id!)],
			emptied: nestedPayload.length === 0,
		};
	}

	if (nestedPayload !== null && typeof nestedPayload === 'object') {
		const updatedRows: Partial<UserIdentity>[] = toArray(
			nestedPayload['update'] ?? [],
		);

		return {
			created: toArray(nestedPayload['create'] ?? []),
			updated: updatedRows,
			deleted: toArray(nestedPayload['delete'] ?? []),
			namedIds: updatedRows.map((identityRow) => identityRow.id!),
			emptied: false,
		};
	}

	return { created: [], updated: [], deleted: [], namedIds: [], emptied: false };
}

/** Point 6 C: a nested or direct identity update writes `primary` only */
function refuseUnpatchableIdentityKeys(
	identityRows: Partial<UserIdentity>[],
): void {
	for (const identityRow of identityRows) {
		const refusedKey = Object.keys(identityRow).find((identityKey) => {
			return identityKey !== 'id'
				&& !PATCHABLE_IDENTITY_KEYS.includes(identityKey);
		});

		if (refusedKey !== undefined) {
			throw new InvalidPayloadError({
				reason: `You can't change the ${JSON.stringify(refusedKey)} value manually`,
			});
		}
	}

	refuseNonBooleanPrimary(identityRows);
}

/** Point 18 A: Directus casts no type on write, a string "false" is truthy */
function refuseNonBooleanPrimary(identityRows: Partial<UserIdentity>[]): void {
	const castedRow = identityRows.find((identityRow) => {
		return identityRow.primary !== undefined
			&& typeof identityRow.primary !== 'boolean';
	});

	if (castedRow !== undefined) {
		throw new InvalidPayloadError({ reason: '"primary" must be a boolean' });
	}
}

/**
 * Point 28 A: a nested create takes the keys a new identity starts with; an
 * `id` would turn it into an update moving that row to the new user.
 */
function refuseUncreatableIdentityKeys(
	identityRows: Partial<UserIdentity>[],
): void {
	const refusedRow = identityRows.find((identityRow) => {
		return Object.keys(identityRow).some((identityKey) => {
			return !CREATABLE_IDENTITY_KEYS.includes(identityKey);
		});
	});

	if (refusedRow !== undefined) {
		throw new InvalidPayloadError({ reason: UNCREATABLE_IDENTITY_REASON });
	}
}

function toPasswordIdentityValues(
	identityRows: Partial<UserIdentity>[],
): string[] {
	return identityRows
		.filter((identityRow) => identityRow.kind === PASSWORD_IDENTITY_KIND)
		.map((identityRow) => identityRow.value!);
}

export class UsersService extends ItemsService {
	constructor(options: AbstractServiceOptions) {
		super('directus_users', options);

		this.knex = options.knex || getDatabase();
		this.accountability = options.accountability || null;
		this.schema = options.schema;
	}

	/**
	 * User email has to be unique case-insensitive. This is an additional check to make sure that
	 * the email is unique regardless of casing
	 */
	private async checkUniqueEmails(emails: string[]): Promise<void> {
		emails = emails.map((email) => email.toLowerCase());

		const duplicates = emails.filter((value, index, array) => array.indexOf(value) !== index);

		if (duplicates.length) {
			throw new RecordNotUniqueError({
				collection: IDENTITIES_COLLECTION,
				field: 'value',
				value: '[' + String(duplicates) + ']',
			});
		}

		const results = await this.knex
			.select('value')
			.from(IDENTITIES_COLLECTION)
			.where('kind', PASSWORD_IDENTITY_KIND)
			.whereRaw(`LOWER(??) IN (${emails.map(() => '?')})`, ['value', ...emails]);

		if (results.length) {
			throw new RecordNotUniqueError({
				collection: IDENTITIES_COLLECTION,
				field: 'value',
				value: '[' + String(emails) + ']',
			});
		}
	}

	/**
	 * Check if the provided password matches the strictness as configured in
	 * directus_settings.auth_password_policy
	 */
	private async checkPasswordPolicy(passwords: string[]): Promise<void> {
		const settingsService = new SettingsService({
			schema: this.schema,
			knex: this.knex,
		});

		const { auth_password_policy: policyRegExString } = await settingsService.readSingleton({
			fields: ['auth_password_policy'],
		});

		if (!policyRegExString) {
			return;
		}

		const wrapped = policyRegExString.startsWith('/') && policyRegExString.endsWith('/');
		const regex = new RegExp(wrapped ? policyRegExString.slice(1, -1) : policyRegExString);

		for (const password of passwords) {
			if (!regex.test(password)) {
				throw new FailedValidationError(
					joiValidationErrorItemToErrorExtensions({
						message: `Provided password doesn't match password policy`,
						path: ['password'],
						type: 'custom.pattern.base',
						context: {
							value: password,
						},
					}),
				);
			}
		}
	}

	/**
	 * Clear users' sessions to log them out
	 */
	private async clearUserSessions(userKeys: PrimaryKey[], excludeSession?: string): Promise<void> {
		if (excludeSession) {
			await this.knex
				.from('directus_sessions')
				.whereIn('user', userKeys)
				.andWhereNot('token', '=', excludeSession)
				.delete();
		} else {
			await this.knex.from('directus_sessions').whereIn('user', userKeys).delete();
		}
	}

	/**
	 * Get basic information of user identified by email
	 */
	private async getUserByEmail(email: string): Promise<{
		id: string;
		role: string;
		status: string;
		password: string;
		email: string;
		emailIdentity: string;
	} | undefined> {
		const emailIdentity = await fetchIdentityByKindValue(
			this.knex,
			PASSWORD_IDENTITY_KIND,
			email,
		);

		if (!emailIdentity) {
			return undefined;
		}

		const user = await this.knex
			.select('id', 'role', 'status', 'password')
			.from('directus_users')
			.where('id', emailIdentity.user)
			.first();

		return user
? { ...user, email: emailIdentity.value, emailIdentity: emailIdentity.id }
: undefined;
	}

	/**
	 * The keys `directus_users` held before identities are refused, never
	 * silently dropped: the identity is written itself, nested or by its own
	 * endpoints.
	 *
	 * @throws InvalidPayloadError
	 */
	private refuseIdentityKeys(data: Partial<Item>): void {
		const identityKey = IDENTITY_PAYLOAD_KEYS
			.find((payloadKey) => payloadKey in data);

		if (identityKey !== undefined) {
			throw new InvalidPayloadError({
				reason: `Users have no ${JSON.stringify(identityKey)} field: write the`
					+ ' identity itself',
			});
		}
	}

	/**
	 * The addresses of the password identities a payload adds: valid emails,
	 * held by no other account, case aside.
	 */
	private async checkPasswordIdentityValues(
		identityRows: Partial<UserIdentity>[],
	): Promise<void> {
		const passwordValues = toPasswordIdentityValues(identityRows);

		if (passwordValues.length > 0) {
			this.validateEmail(passwordValues);
			await this.checkUniqueEmails(passwordValues);
		}
	}

	/**
	 * Point 28 A: a row a users payload names by id is linked to that user, so
	 * a row of another account would move to it.
	 *
	 * @throws ForbiddenError naming the first row the users don't hold
	 */
	private async refuseForeignNestedIdentities(
		keys: PrimaryKey[],
		nestedIdentities: NestedIdentities,
	): Promise<void> {
		if (nestedIdentities.namedIds.length === 0) {
			return;
		}

		const namedRows: { id: string; user: string }[] = await this.knex
			.select('id', 'user')
			.from(IDENTITIES_COLLECTION)
			.whereIn('id', nestedIdentities.namedIds);

		// One row named for several users would end up on the last of them
		const ownedIds = keys.length === 1
			? namedRows
				.filter((namedRow) => namedRow.user === String(keys[0]))
				.map((namedRow) => namedRow.id)
			: [];

		const foreignId = nestedIdentities.namedIds
			.find((namedId) => !ownedIds.includes(String(namedId)));

		if (foreignId !== undefined) {
			throw new ForbiddenError({
				reason: `The identity ${JSON.stringify(foreignId)} isn't one of the`
					+ ' account\'s',
			});
		}
	}

	/**
	 * Point 6 A: `identities: []` or `{ delete: [...] }` deletes rows bypassing
	 * removeIdentity, which keeps the account's last identity.
	 *
	 * @throws InvalidPayloadError when a user would hold no identity
	 */
	private async refuseIdentitylessUsers(
		keys: PrimaryKey[],
		nestedIdentities: NestedIdentities,
	): Promise<void> {
		if (nestedIdentities.created.length > 0) {
			return;
		}

		let emptiedUser = nestedIdentities.emptied;

		if (!emptiedUser && nestedIdentities.deleted.length > 0) {
			const keptUsers: { user: string }[] = await this.knex
				.distinct('user')
				.from(IDENTITIES_COLLECTION)
				.whereIn('user', keys)
				.whereNotIn('id', nestedIdentities.deleted);

			emptiedUser = keptUsers.length < keys.length;
		}

		if (emptiedUser) {
			throw new InvalidPayloadError({
				reason: 'A user keeps at least one identity',
			});
		}
	}

	/**
	 * Create URL for inviting users
	 */
	private inviteUrl(email: string, url: string | null): string {
		const payload = { email, scope: 'invite' };

		const token = jwt.sign(payload, getSecret(), {
			expiresIn: env['USER_INVITE_TOKEN_TTL'] as StringValue | number,
			issuer: 'directus',
		});

		return (url
			? new Url(url)
			: new Url(env['PUBLIC_URL']).addPath('admin', 'accept-invite'))
			.setQuery('token', token)
			.toString();
	}

	/**
	 * Validate array of emails. Intended to be used with create/update users
	 */
	private validateEmail(input: string | string[]) {
		const emails = Array.isArray(input) ? input : [input];

		const schema = Joi.string().email().required();

		for (const email of emails) {
			const { error } = schema.validate(email);

			if (error) {
				// Point 19 A: the address is the identity's `value`
				throw new FailedValidationError({
					field: 'value',
					type: 'email',
					path: [],
				});
			}
		}
	}

	/**
	 * Create multiple new users
	 */
	override async createMany(data: Partial<Item>[], opts: MutationOptions = {}): Promise<PrimaryKey[]> {
		// Point 1.6 A: an invited user's password is random, accepting the
		// invite sets the one the policy checks
		const passwords = data
			.filter((payload) => 'password' in payload && payload['password'] !== null)
			.filter((payload) => payload['status'] !== 'invited')
			.map((payload) => payload['password']);

		const someActive = data.some((payload) => !('status' in payload) || payload['status'] === 'active');

		try {
			const createdIdentities: Partial<UserIdentity>[] = [];

			for (const payload of data) {
				this.refuseIdentityKeys(payload);

				const nestedIdentities = toNestedIdentities(payload);

				// A row named by id is linked to the new user, whoever holds it
				if (nestedIdentities.namedIds.length > 0) {
					throw new InvalidPayloadError({ reason: UNCREATABLE_IDENTITY_REASON });
				}

				// The api's own logic writes with no accountability and stores the
				// SSO fields of a registered identity
				if (this.accountability !== null) {
					refuseUncreatableIdentityKeys(nestedIdentities.created);
				}

				refuseNonBooleanPrimary(nestedIdentities.created);

				const identityRows = nestedIdentities.created;

				if (identityRows.length === 0) {
					throw new InvalidPayloadError({ reason: 'A user needs an identity' });
				}

				const hasPasswordIdentity = identityRows.some((identityRow) => {
					return identityRow.kind === PASSWORD_IDENTITY_KIND;
				});

				// Point 1.5 A: no reset sets a first password, an admin invites
				const passwordMissing = payload['password'] === undefined
					|| payload['password'] === null;

				if (hasPasswordIdentity && passwordMissing) {
					throw new InvalidPayloadError({
						reason: 'A password identity needs a password',
					});
				}

				createdIdentities.push(...identityRows);
			}

			await this.checkPasswordIdentityValues(createdIdentities);

			if (passwords.length) {
				await this.checkPasswordPolicy(passwords);
			}
		} catch (err: any) {
			opts.preMutationError = err;
		}

		if (someActive) {
			// Creating users only requires checking user limits if the users are active, no need to care about the role
			opts.userIntegrityCheckFlags =
				(opts.userIntegrityCheckFlags ?? UserIntegrityCheckFlag.None) | UserIntegrityCheckFlag.UserLimits;

			opts.onRequireUserIntegrityCheck?.(opts.userIntegrityCheckFlags);
		}

		// Use generic ItemsService to avoid calling `UserService.createOne` to
		// avoid additional work of validating emails, as this requires one query
		// per email if done in `createOne`. Its nested identities are written in
		// the transaction of the users rows.
		return await new ItemsService(this.collection, {
			schema: this.schema,
			accountability: this.accountability,
			knex: this.knex,
		}).createMany(data, opts);
	}

	/**
	 * Update users in groups, each group one change applied to the keys it names.
	 * Every update entrypoint funnels through here.
	 */
	override async updateGroups(
		groups: UpdateGroup<Item>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		for (const { data, keys } of groups) {
			try {
				this.refuseIdentityKeys(data);

				const nestedIdentities = toNestedIdentities(data);

				refuseUnpatchableIdentityKeys(nestedIdentities.updated);

				if (this.accountability !== null) {
					refuseUncreatableIdentityKeys(nestedIdentities.created);
				}

				refuseNonBooleanPrimary(nestedIdentities.created);

				await this.refuseForeignNestedIdentities(keys, nestedIdentities);
				await this.refuseIdentitylessUsers(keys, nestedIdentities);

				// One address can belong to one user only, across every key.
				const addedValues = toPasswordIdentityValues(nestedIdentities.created);

				if (keys.length > 1 && addedValues.length > 0) {
					throw new RecordNotUniqueError({
						collection: IDENTITIES_COLLECTION,
						field: 'value',
						value: null,
					});
				}

				await this.checkPasswordIdentityValues(nestedIdentities.created);

				if (data['password']) {
					await this.checkPasswordPolicy([data['password']]);
				}

				if (data['tfa_secret'] !== undefined) {
					throw new InvalidPayloadError({
						reason: `You can't change the "tfa_secret" value manually`,
					});
				}
			}
			catch (err: any) {
				opts.preMutationErrorsByKey ??= new Map();

				for (const key of keys) {
					if (!opts.preMutationErrorsByKey.has(String(key))) {
						opts.preMutationErrorsByKey.set(String(key), err);
					}
				}
			}
		}

		return await super.updateGroups(groups, opts);
	}

	protected override requiredIntegrityChecks(
		groups: UpdateGroup<Item>[],
	): UserIntegrityCheckFlag {
		let integrityCheckFlags = UserIntegrityCheckFlag.None;

		for (const { data } of groups) {
			if ('role' in data) {
				integrityCheckFlags |= UserIntegrityCheckFlag.All;
			}

			if ('status' in data) {
				if (data['status'] === 'active') {
					// User are being activated, no need to check if there are enough admins
					integrityCheckFlags |= UserIntegrityCheckFlag.UserLimits;
				}
				else {
					integrityCheckFlags |= UserIntegrityCheckFlag.All;
				}
			}
		}

		return integrityCheckFlags;
	}

	protected override async applyUpdateSideEffects(
		groups: UpdateGroup<Item>[],
		opts: MutationOptions,
	): Promise<void> {
		for (const { data, keys } of groups) {
			if (data['status'] !== undefined && data['status'] !== 'active') {
				await this.clearUserSessions(keys);
			}
			else if (data['password'] !== undefined) {
				await this.clearUserSessions(keys, this.accountability?.session);
			}
		}

		// Only clear the caches if the role has been updated
		if (groups.some(({ data }) => 'role' in data)) {
			await this.clearCaches(opts);
		}

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		if (groups.some(({ data }) => 'identities' in data)) {
			await this.flushIdentityContexts();
		}
	}

	/**
	 * Delete multiple users by primary key
	 */
	override async deleteMany(keys: PrimaryKey[], opts: MutationOptions = {}): Promise<PrimaryKey[]> {
		if (opts?.onRequireUserIntegrityCheck) {
			opts.onRequireUserIntegrityCheck(opts?.userIntegrityCheckFlags ?? UserIntegrityCheckFlag.None);
		} else {
			try {
				await validateRemainingAdminUsers({ excludeUsers: keys }, { knex: this.knex, schema: this.schema });
			} catch (err: any) {
				opts.preMutationError = err;
			}
		}

		opts.mutationTracker ??= this.createMutationTracker();

		// Held until the delete's transaction ends: a hook fired inside it would read
		// the users still there, or wait on the rows it locks. Inside a caller's
		// transaction that is the caller's `bypassEmitAction`, or this call's end.
		const heldActionEvents: ActionEventParams[] = [];

		// Manual constraint, see https://github.com/directus/directus/pull/19912
		const userReferences = [
			['directus_comments', 'user_updated'],
			['directus_notifications', 'sender'],
			['directus_versions', 'user_updated'],
		] as const;

		// In the delete's transaction: a delete refused there rolls it back.
		await transactionHoldingActions(this.knex, heldActionEvents, async (trx) => {
			// Through ItemsService so the cache purges the nulled rows, without the
			// hooks, activity and revisions the raw update never had.
			if (!opts.preMutationError) {
				for (const [collection, userField] of userReferences) {
					const itemsService = new ItemsService(collection, {
						knex: trx,
						schema: this.schema,
					});

					const unlinkedKeys = await itemsService.getKeysByQuery(
						{
							filter: { [userField]: { _in: keys } },
							limit: -1,
						},
						{ emitEvents: false },
					);

					for (const keyChunk of chunk(unlinkedKeys, UNLINK_CHUNK_SIZE)) {
						await itemsService.updateMany(
							keyChunk,
							{ [userField]: null },
							{ emitEvents: false },
						);
					}
				}
			}

			await new ItemsService('directus_users', {
				knex: trx,
				schema: this.schema,
				accountability: this.accountability,
				nested: this.nested,
			}).deleteMany(keys, {
				...opts,
				bypassEmitAction: opts.bypassEmitAction ?? ((actionEvent) => {
					heldActionEvents.push(actionEvent);
				}),
			});
		}, opts.mutationTracker.snapshot());

		const emitting = Promise.all(heldActionEvents.map((actionEvent) => {
			return emitter.emitAction(
				actionEvent.event,
				actionEvent.meta,
				actionEvent.context,
			);
		}));

		if (opts.awaitActionHooks !== false) {
			await emitting;
		}

		await this.clearUserSessions(keys);

		return keys;
	}

	async inviteUser(email: string | string[], role: string, url: string | null, subject?: string | null): Promise<void> {
		const opts: MutationOptions = {};

		try {
			if (url && isUrlAllowed(url, env['USER_INVITE_URL_ALLOW_LIST']) === false) {
				throw new InvalidPayloadError({ reason: `URL "${url}" can't be used to invite users` });
			}
		} catch (err: any) {
			opts.preMutationError = err;
		}

		const emails = toArray(email);

		const mailService = new MailService({
			schema: this.schema,
			accountability: this.accountability,
		});

		for (const email of emails) {
			// Check if user is known
			const user = await this.getUserByEmail(email);

			// Create user first to verify uniqueness if unknown
			if (isEmpty(user)) {
				await this.createOne({
					identities: [{
						kind: PASSWORD_IDENTITY_KIND,
						value: email,
						primary: true,
					}],
					// Point 1.6 A: a password nobody knows, replaced on accept
					password: randomBytes(32).toString('base64url'),
					role,
					status: 'invited',
				}, opts);

				// For known users update role if changed
			} else if (user.status === 'invited' && user.role !== role) {
				await this.updateOne(user.id, { role }, opts);
			}
			else if (opts.preMutationError) {
				throw opts.preMutationError;
			}

			// Send invite for new and already invited users
			if (isEmpty(user) || user.status === 'invited') {
				const subjectLine = subject ?? "You've been invited";

				mailService
					.send({
						to: user?.email ?? email,
						subject: subjectLine,
						template: {
							name: 'user-invitation',
							data: {
								url: this.inviteUrl(user?.email ?? email, url),
								email: user?.email ?? email,
							},
						},
					})
					.catch((error) => {
						logger.error(error, `Could not send user invitation mail`);
					});
			}
		}
	}

	async acceptInvite(token: string, password: string): Promise<void> {
		const { email, scope } = verifyJWT(token, getSecret()) as {
			email: string;
			scope: string;
		};

		if (scope !== 'invite')
			throw new ForbiddenError({
				reason: 'Not an invite token',
			});

		const user = await this.getUserByEmail(email);

		if (user?.status !== 'invited') {
			throw new InvalidPayloadError({ reason: `Email address ${email} hasn't been invited` });
		}

		// One transaction: the mailed token proved the invited address
		await transaction(this.knex, async (trx) => {
			// Allow unauthenticated update
			const service = new UsersService({
				knex: trx,
				schema: this.schema,
			});

			await service.updateOne(user.id, { password, status: 'active' });

			await identitiesService({ knex: trx, schema: this.schema })
				.updateOne(user.emailIdentity, { verified: true });
		});

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await this.flushIdentityContexts();
	}

	async registerUser(input: RegisterUserInput) {
		if (
			input.verification_url &&
			isUrlAllowed(
				input.verification_url,
				env['USER_REGISTER_URL_ALLOW_LIST'],
			) === false
		) {
			throw new InvalidPayloadError({
				reason: `URL "${input.verification_url}" can't be used to verify registered users`,
			});
		}

		const STALL_TIME = env['REGISTER_STALL_TIME'];
		const timeStart = performance.now();
		const serviceOptions: AbstractServiceOptions = { accountability: this.accountability, schema: this.schema };

		// Point 32 B: the password provider is named `default`
		const settings = await readPublicRegistrationOrRefuse(
			{ knex: this.knex, schema: this.schema },
			env['AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION'],
		);

		const publicRegistrationRole = settings.public_registration_role;

		const hasEmailVerification = settings.public_registration_verify_email;

		const emailFilter = settings.public_registration_email_filter;
		const first_name = input.first_name ?? null;
		const last_name = input.last_name ?? null;

		const partialUser: Partial<Item> = {
			// Required fields
			identities: [{
				kind: PASSWORD_IDENTITY_KIND,
				value: input.email,
				verified: false,
				primary: true,
			}],
			password: input.password,
			role: publicRegistrationRole,
			status: hasEmailVerification ? 'unverified' : 'active',
			// Optional fields
			first_name,
			last_name,
		};

		if (emailFilter && validatePayload(emailFilter, { email: input.email }).length !== 0) {
			await stall(STALL_TIME, timeStart);
			throw new ForbiddenError({
				reason: 'Invalid payload',
			});
		}

		const user = await this.getUserByEmail(input.email);

		if (isEmpty(user)) {
			await this.createOne(partialUser);
		}
		// We want to be able to re-send the verification email
		else if (user.status !== ('unverified' satisfies User['status'])) {
			// Point 9 A: an address another account holds, verified or not, is
			// never registered twice
			await stall(STALL_TIME, timeStart);

			throw new RecordNotUniqueError({
				collection: IDENTITIES_COLLECTION,
				field: 'value',
				value: null,
			});
		}

		if (hasEmailVerification) {
			const mailService = new MailService(serviceOptions);
			const payload = { email: input.email, scope: 'pending-registration' };

			const token = jwt.sign(payload, env['SECRET'] as string, {
				expiresIn: env['EMAIL_VERIFICATION_TOKEN_TTL'] as StringValue | number,
				issuer: 'directus',
			});

			const verificationUrl = (
				input.verification_url
					? new Url(input.verification_url)
					: new Url(env['PUBLIC_URL']).addPath('users', 'register', 'verify-email')
			)
				.setQuery('token', token)
				.toString();

			mailService
				.send({
					to: input.email,
					subject: 'Verify your email address', // TODO: translate after theres support for internationalized emails
					template: {
						name: 'user-registration',
						data: {
							url: verificationUrl,
							email: input.email,
							first_name,
							last_name,
						},
					},
				})
				.catch((error) => {
					logger.error(error, 'Could not send email verification mail');
				});
		}

		await stall(STALL_TIME, timeStart);
	}

	async verifyRegistration(token: string): Promise<string> {
		const { email, scope } = verifyJWT(token, env['SECRET'] as string) as {
			email: string;
			scope: string;
		};

		if (scope !== 'pending-registration')
			throw new ForbiddenError({
				reason: 'Not a pending registration token',
			});

		const user = await this.getUserByEmail(email);

		if (user?.status !== ('unverified' satisfies User['status'])) {
			throw new InvalidPayloadError({ reason: 'Invalid verification code' });
		}

		// One transaction: an active account never keeps an unverified address
		await transaction(this.knex, async (trx) => {
			await new UsersService({
				knex: trx,
				schema: this.schema,
				accountability: this.accountability,
			}).updateOne(user.id, { status: 'active' });

			// The registration mail reached this address
			await identitiesService({ knex: trx, schema: this.schema })
				.updateOne(user.emailIdentity, { verified: true });
		});

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await this.flushIdentityContexts();

		return user.id;
	}

	async requestPasswordReset(email: string, url: string | null, subject?: string | null): Promise<void> {
		const STALL_TIME = 500;
		const timeStart = performance.now();

		if (url && isUrlAllowed(url, env['PASSWORD_RESET_URL_ALLOW_LIST']) === false) {
			throw new InvalidPayloadError({
				reason: `URL "${url}" can't be used to reset passwords`,
			});
		}

		const mailService = new MailService({
			schema: this.schema,
			knex: this.knex,
			accountability: this.accountability,
		});

		// Point 1 A: an unverified address gets the token too, the reset
		// proves its inbox
		const user = await this.getUserByEmail(email);

		if (user?.status !== 'active') {
			await stall(STALL_TIME, timeStart);
			throw new ForbiddenError({
				reason: 'Inactive user',
			});
		}

		// Point 10: a first password is set from a logged-in session only, so an
		// account the IdP offboards stays locked out
		if (!user.password) {
			await stall(STALL_TIME, timeStart);
			throw new ForbiddenError({
				reason: 'No password is set on this account',
			});
		}

		const payload = { email: user.email, scope: 'password-reset', hash: getSimpleHash('' + user.password) };
		const token = jwt.sign(payload, getSecret(), { expiresIn: '1d', issuer: 'directus' });

		const acceptUrl = (url
			? new Url(url)
			: new Url(env['PUBLIC_URL']).addPath('admin', 'reset-password'))
			.setQuery('token', token)
			.toString();

		const subjectLine = subject ? subject : 'Password Reset Request';

		mailService
			.send({
				to: user.email,
				subject: subjectLine,
				template: {
					name: 'password-reset',
					data: {
						url: acceptUrl,
						email: user.email,
					},
				},
			})
			.catch((error) => {
				logger.error(error, `Could not send password reset mail`);
			});

		await stall(STALL_TIME, timeStart);
	}

	async resetPassword(token: string, password: string): Promise<void> {
		const { email, scope, hash } = verifyJWT(token, getSecret()) as {
			email: string;
			scope: string;
			hash: string;
		};

		if (scope !== 'password-reset' || !hash)
			throw new ForbiddenError({
				reason: 'Not a password reset token',
			});

		const opts: MutationOptions = {};

		try {
			await this.checkPasswordPolicy([password]);
		} catch (err: any) {
			opts.preMutationError = err;
		}

		const user = await this.getUserByEmail(email);

		if (user?.status !== 'active') {
			throw new ForbiddenError({
				reason: 'Inactive user',
			});
		}

		if (!user.password) {
			throw new ForbiddenError({
				reason: 'No password is set on this account',
			});
		}

		if (hash !== getSimpleHash('' + user.password)) {
			throw new ForbiddenError({
				reason: 'Bad user credentials',
			});
		}

		// One transaction: the mailed token proved the address it reset
		await transaction(this.knex, async (trx) => {
			// Allow unauthenticated update
			const service = new UsersService({
				knex: trx,
				schema: this.schema,
				accountability: {
					...(this.accountability ?? createDefaultAccountability()),
					admin: true, // We need to skip permissions checks for the update call below
				},
			});

			await service.updateOne(user.id, { password, status: 'active' }, opts);

			await identitiesService({ knex: trx, schema: this.schema })
				.updateOne(user.emailIdentity, { verified: true });
		});

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await this.flushIdentityContexts();
	}

	/**
	 * Point 6 C: adds a password identity to the account, unverified and not
	 * primary. Point 29.1 A: it mails the address a token verifying it only
	 * when EMAIL_VERIFICATION_ON_IDENTITY_ADD is true. Point 1.4 A: an
	 * account with no password takes its first one with it, an account with a
	 * password takes none.
	 *
	 * @returns the id of the identity added
	 * @throws InvalidPayloadError when the password is missing or not wanted
	 */
	async addPasswordIdentity(
		userId: string,
		emailAddress: string,
		firstPassword?: string,
	): Promise<string> {
		await this.checkPasswordIdentityValues([
			{ kind: PASSWORD_IDENTITY_KIND, value: emailAddress },
		]);

		const accountRow: { password: string | null } | undefined = await this.knex
			.select('password')
			.from('directus_users')
			.where('id', userId)
			.first();

		if (!accountRow?.password && firstPassword === undefined) {
			throw new InvalidPayloadError({
				reason: 'An account with no password needs one with its first'
					+ ' password identity',
			});
		}

		if (accountRow?.password && firstPassword !== undefined) {
			throw new InvalidPayloadError({
				reason: 'An account with a password takes none with a password'
					+ ' identity',
			});
		}

		if (firstPassword !== undefined) {
			await this.checkPasswordPolicy([firstPassword]);
		}

		// Point 29.1 A: the add mails the token only when set to
		const mailsVerification = env['EMAIL_VERIFICATION_ON_IDENTITY_ADD'] === true;

		if (mailsVerification) {
			await this.spendVerificationMail(userId);
		}

		const identityId = await transaction(this.knex, async (trx) => {
			const createdId = await identitiesService({
				knex: trx,
				schema: this.schema,
			}).createOne({
				user: userId,
				kind: PASSWORD_IDENTITY_KIND,
				value: emailAddress,
				verified: false,
				primary: false,
			}) as string;

			if (firstPassword !== undefined) {
				await new ItemsService('directus_users', {
					knex: trx,
					schema: this.schema,
					accountability: null,
				}).updateOne(userId, { password: firstPassword });
			}

			return createdId;
		});

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await this.flushIdentityContexts();

		if (mailsVerification) {
			this.mailIdentityVerification(identityId, emailAddress);
		}

		return identityId;
	}

	/**
	 * Point 20 A: mails the token verifying one of the account's unverified
	 * password identities.
	 *
	 * @throws ForbiddenError when the identity isn't the account's
	 * @throws InvalidPayloadError when it is no password identity, or verified
	 * @throws HitRateLimitError past the account's login attempts
	 */
	async requestIdentityVerification(
		userId: string,
		identityId: string,
	): Promise<void> {
		const userIdentities: Pick<UserIdentity, 'id' | 'kind' | 'value' | 'verified'>[]
			= await this.knex
				.select('id', 'kind', 'value', 'verified')
				.from(IDENTITIES_COLLECTION)
				.where('user', userId);

		refuseForeignIdentity(userIdentities, identityId);

		const mailedIdentity = userIdentities
			.find((userIdentity) => userIdentity.id === identityId)!;

		if (mailedIdentity.kind !== PASSWORD_IDENTITY_KIND) {
			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(identityId)} has no address`
					+ ' to verify',
			});
		}

		if (mailedIdentity.verified) {
			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(identityId)} is verified`
					+ ' already',
			});
		}

		await this.spendVerificationMail(userId);
		this.mailIdentityVerification(identityId, mailedIdentity.value);
	}

	/**
	 * Point 20 A: the mailed token comes back, the address it reached is
	 * verified.
	 *
	 * @throws ForbiddenError for another token's scope
	 * @throws InvalidPayloadError when the identity is gone
	 */
	async verifyIdentity(token: string): Promise<void> {
		const { identity: identityId, scope } = verifyJWT(token, getSecret()) as {
			identity: string;
			scope: string;
		};

		if (scope !== 'identity-verification') {
			throw new ForbiddenError({
				reason: 'Not an identity verification token',
			});
		}

		await transaction(this.knex, async (trx) => {
			const mailedIdentity: { id: string } | undefined = await trx
				.select('id')
				.from(IDENTITIES_COLLECTION)
				.where({ id: identityId, kind: PASSWORD_IDENTITY_KIND })
				.first();

			if (!mailedIdentity) {
				throw new InvalidPayloadError({ reason: 'Invalid verification code' });
			}

			await identitiesService({ knex: trx, schema: this.schema })
				.updateOne(identityId, { verified: true });
		});

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await this.flushIdentityContexts();
	}

	private async spendVerificationMail(userId: string): Promise<void> {
		const { auth_login_attempts: allowedAttempts } = await new SettingsService({
			knex: this.knex,
			schema: this.schema,
		}).readSingleton({ fields: ['auth_login_attempts'] });

		// No attempts setting limits no login, so no mail either
		if (allowedAttempts === null || allowedAttempts === undefined) {
			return;
		}

		verificationMailLimiter.points = allowedAttempts;

		try {
			await verificationMailLimiter.consume(userId);
		}
		catch (error) {
			if (error instanceof RateLimiterRes) {
				throw new HitRateLimitError({
					limit: allowedAttempts,
					reset: new Date(Date.now() + error.msBeforeNext),
				});
			}

			throw error;
		}
	}

	private mailIdentityVerification(
		identityId: string,
		emailAddress: string,
	): void {
		const token = jwt.sign(
			{ identity: identityId, scope: 'identity-verification' },
			getSecret(),
			{
				expiresIn: env['EMAIL_VERIFICATION_TOKEN_TTL'] as StringValue | number,
				issuer: 'directus',
			},
		);

		const verificationUrl = new Url(env['PUBLIC_URL'])
			.addPath('users', 'identities', 'verify-email')
			.setQuery('token', token)
			.toString();

		new MailService({ schema: this.schema, knex: this.knex, accountability: null })
			.send({
				to: emailAddress,
				subject: 'Verify your email address',
				text: `Verify this address: ${verificationUrl}`,
			})
			.catch((error) => {
				logger.error(error, `Could not send address verification mail`);
			});
	}

	/**
	 * Point 6 C: an identity's `primary` is written, never its `value`. The
	 * account's other identity flagged `primary` loses the flag.
	 *
	 * @throws ForbiddenError when the identity isn't the account's
	 * @throws InvalidPayloadError on any key but `primary`
	 */
	async updateIdentity(
		userId: string,
		identityId: string,
		data: Partial<UserIdentity>,
	): Promise<void> {
		refuseUnpatchableIdentityKeys([data]);

		await transaction(this.knex, async (trx) => {
			// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent writes of one
			// account's identities both read the rows before either writes
			const userIdentities: { id: string; primary: boolean }[] = await trx
				.select('id', 'primary')
				.from(IDENTITIES_COLLECTION)
				.where('user', userId)
				.forUpdate();

			refuseForeignIdentity(userIdentities, identityId);

			if (data.primary === undefined) {
				return;
			}

			const service = identitiesService({ knex: trx, schema: this.schema });

			const flaggedIds = userIdentities
				.filter((userIdentity) => {
					return userIdentity.primary && userIdentity.id !== identityId;
				})
				.map((userIdentity) => userIdentity.id);

			if (data.primary && flaggedIds.length > 0) {
				await service.updateMany(flaggedIds, { primary: false });
			}

			await service.updateOne(identityId, { primary: data.primary });
		});

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await this.flushIdentityContexts();
	}

	/**
	 * Point 4: removes one of the account's identities and the sessions it
	 * opened. An account left with no identity flagged `primary` is shown by
	 * its oldest.
	 *
	 * @throws ForbiddenError when the identity isn't the account's
	 * @throws InvalidPayloadError when it is the account's last identity
	 */
	async removeIdentity(userId: string, identityId: string): Promise<void> {
		await transaction(this.knex, async (trx) => {
			// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent writes of one
			// account's identities both read the rows before either writes
			const userIdentities: { id: string }[] = await trx
				.select('id')
				.from(IDENTITIES_COLLECTION)
				.where('user', userId)
				.forUpdate();

			refuseForeignIdentity(userIdentities, identityId);

			if (userIdentities.length === 1) {
				throw new InvalidPayloadError({
					reason: `The identity ${JSON.stringify(identityId)} is the account's`
						+ ' last identity',
				});
			}

			await identitiesService({ knex: trx, schema: this.schema })
				.deleteOne(identityId);
		});

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		await this.flushIdentityContexts();
	}

	private async flushIdentityContexts() {
		await flushResponseCacheAfterCommit(this.knex, this.cache);
	}

	private async clearCaches(opts?: MutationOptions) {
		await clearCachesAfterCommit(this.knex, this.cache, opts);
	}
}

function refuseForeignIdentity(
	userIdentities: { id: string }[],
	identityId: string,
): void {
	if (!userIdentities.some((userIdentity) => userIdentity.id === identityId)) {
		throw new ForbiddenError({
			reason: `The identity ${JSON.stringify(identityId)} isn't one of the`
				+ ' account\'s',
		});
	}
}

/**
 * Null accountability: an identity write the account's owner asked through
 * its own endpoints, checked there, writes no revision.
 */
function identitiesService(context: {
	knex: Knex;
	schema: AbstractServiceOptions['schema'];
}): ItemsService<UserIdentity> {
	return new ItemsService<UserIdentity>(IDENTITIES_COLLECTION, {
		knex: context.knex,
		schema: context.schema,
		accountability: null,
	});
}

export type PublicRegistrationSettings = {
	public_registration_role: string | null;
	public_registration_verify_email: boolean;
	public_registration_email_filter: Filter | null;
};

/**
 * Point 32 B: `public_registration` opens registration, a provider's
 * `AUTH_<P>_ALLOW_PUBLIC_REGISTRATION=false` closes it for that provider only,
 * and `true` never opens what the setting closed.
 *
 * @throws ForbiddenError when registration is closed for that provider
 */
export async function readPublicRegistrationOrRefuse(
	context: { knex: Knex; schema: AbstractServiceOptions['schema'] },
	providerFlag: unknown,
): Promise<PublicRegistrationSettings> {
	const settings = await new SettingsService({
		knex: context.knex,
		schema: context.schema,
	}).readSingleton({
		fields: [
			'public_registration',
			'public_registration_verify_email',
			'public_registration_role',
			'public_registration_email_filter',
		],
	});

	if (settings?.['public_registration'] != true || providerFlag === false) {
		throw new ForbiddenError({
			reason: 'Public registration is disabled',
		});
	}

	return {
		public_registration_role: settings['public_registration_role'] ?? null,
		public_registration_verify_email:
			Boolean(settings['public_registration_verify_email']),
		public_registration_email_filter:
			settings['public_registration_email_filter'] ?? null,
	};
}
