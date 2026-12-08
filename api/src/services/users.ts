import { useEnv } from '@directus/env';
import {
	ForbiddenError,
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
import type { Knex } from 'knex';
import jwt from 'jsonwebtoken';
import type { StringValue } from 'ms';
import { performance } from 'node:perf_hooks';
import { clearCachesAfterCommit } from '../utils/clear-caches-after-commit.js';
import { EMAIL_AUTH_PROVIDER } from '../constants.js';
import getDatabase from '../database/index.js';
import emitter from '../emitter.js';
import { useLogger } from '../logger/index.js';
import {
	processPayload,
} from '../permissions/modules/process-payload/process-payload.js';
import { validateRemainingAdminUsers } from '../permissions/modules/validate-remaining-admin/validate-remaining-admin-users.js';
import { createDefaultAccountability } from '../permissions/utils/create-default-accountability.js';
import {
	getAuthProviders,
	isPublicRegistrationOpen,
} from '../utils/get-auth-providers.js';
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
	EMAIL_IDENTITY_KIND,
} from '../auth/utils/user-identities.js';
import type { UserIdentity } from '../types/index.js';
import { PRIMARY_IDENTITY_FIELDS } from '../utils/primary-identity-fields.js';
import { transaction } from '../utils/transaction.js';
import { MailService } from './mail/index.js';
import { SettingsService } from './settings.js';
import {
	IDENTITY_WRITE_FLOWS_REASON,
	systemIdentitiesService,
	refuseDoublyFlaggedPrimary,
	refuseNonBooleanPrimary,
	refusePrimaryUnflag,
	refuseUnpatchableIdentityKeys,
	UNFLAGGED_ACCOUNT_REASON,
} from './user-identities.js';
import { refuseStaleReauthentication } from '../auth/utils/reauthentication.js';

const env = useEnv();
const logger = useLogger();

// Bounds the bind parameters of one update and the rows one cache snapshot holds.
const UNLINK_CHUNK_SIZE = 10_000;

/** The keys `directus_users` held before identities: written as identities now */
const IDENTITY_PAYLOAD_KEYS = [
	'email',
	'provider',
	'external_identifier',
	'auth_data',
] as const;

/** Point 28 A: the keys a users payload may send for an identity it creates */
const CREATABLE_IDENTITY_KEYS = [
	'kind',
	'value',
	'primary',
	'verified',
	'date_verified',
	'user_verified',
];

const UNCREATABLE_IDENTITY_REASON = 'A new identity takes "kind", "value",'
	+ ' "primary", "verified", "date_verified" and "user_verified" only';

type NestedIdentities = {
	created: Partial<UserIdentity>[];
	updated: Partial<UserIdentity>[];
	/** The existing rows the payload names, by id: each is linked to the user */
	namedIds: PrimaryKey[];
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
			namedIds: [...keptIds, ...updatedRows.map((identityRow) => identityRow.id!)],
		};
	}

	if (nestedPayload !== null && typeof nestedPayload === 'object') {
		const updatedRows: Partial<UserIdentity>[] = toArray(
			nestedPayload['update'] ?? [],
		);

		return {
			created: toArray(nestedPayload['create'] ?? []),
			updated: updatedRows,
			namedIds: updatedRows.map((identityRow) => identityRow.id!),
		};
	}

	return { created: [], updated: [], namedIds: [] };
}

/**
 * 157 A checked: a write that sets or clears the password, or adds or removes
 * an identity. An array of identities replaces the set, so it may remove one;
 * an `update` alone only flags the primary.
 */
function isCredentialWrite(data: Partial<Item>): boolean {
	const nestedPayload = data['identities'];

	if (data['password'] !== undefined || Array.isArray(nestedPayload)) {
		return true;
	}

	if (nestedPayload === null || typeof nestedPayload !== 'object') {
		return false;
	}

	return toArray(nestedPayload['create'] ?? []).length > 0
		|| toArray(nestedPayload['delete'] ?? []).length > 0;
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

function toEmailIdentityValues(
	identityRows: Partial<UserIdentity>[],
): string[] {
	return identityRows
		.filter((identityRow) => identityRow.kind === EMAIL_IDENTITY_KIND)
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
		emailIdentityId: string;
	} | undefined> {
		const emailIdentity = await fetchIdentityByKindValue(
			this.knex,
			EMAIL_IDENTITY_KIND,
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
? { ...user, email: emailIdentity.value, emailIdentityId: emailIdentity.id }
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

		const computedField = PRIMARY_IDENTITY_FIELDS
			.find((fieldName) => fieldName in data);

		if (computedField !== undefined) {
			throw new InvalidPayloadError({
				reason: `${JSON.stringify(computedField)} of`
					+ ` ${JSON.stringify(this.collection)} is computed from the`
					+ ' identities: write the primary identity instead',
			});
		}
	}

	/**
	 * Point 28 A: a row a users payload names by id is linked to that user, so
	 * a row of another account would move to it. 101 A: the account's primary
	 * identity stays flagged.
	 *
	 * @throws ForbiddenError naming the first row the users don't hold
	 * @throws InvalidPayloadError naming the primary identity the payload unflags
	 */
	private async refuseForeignNestedIdentities(
		keys: PrimaryKey[],
		nestedIdentities: NestedIdentities,
	): Promise<void> {
		if (nestedIdentities.namedIds.length === 0) {
			return;
		}

		const namedRows: { id: string; user: string; primary: boolean }[]
			= await this.knex
				.select('id', 'user', 'primary')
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

		// Read unlocked before the users' transaction: an identity flagged primary
		// meanwhile is unflagged by this write, leaving the account none
		refusePrimaryUnflag(namedRows, nestedIdentities.updated);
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
	 * Create multiple new users
	 */
	override async createMany(data: Partial<Item>[], opts: MutationOptions = {}): Promise<PrimaryKey[]> {
		const passwords = data
			.filter((payload) => 'password' in payload && payload['password'] !== null)
			.map((payload) => payload['password']);

		const someActive = data.some((payload) => !('status' in payload) || payload['status'] === 'active');

		try {
			for (const payload of data) {
				this.refuseIdentityKeys(payload);

				const nestedIdentities = toNestedIdentities(payload);

				// A row named by id is linked to the new user, whoever holds it
				if (nestedIdentities.namedIds.length > 0) {
					throw new InvalidPayloadError({ reason: UNCREATABLE_IDENTITY_REASON });
				}

				this.refuseNonAdminIdentityCreate(nestedIdentities.created);

				// The api's own logic writes with no accountability and stores the
				// SSO fields of a registered identity
				if (this.accountability !== null) {
					refuseUncreatableIdentityKeys(nestedIdentities.created);
				}

				refuseNonBooleanPrimary(nestedIdentities.created);

				if (nestedIdentities.created.length === 0) {
					throw new InvalidPayloadError({ reason: 'A user needs an identity' });
				}

				// 102 B: a new account's identities hold one flagged primary
				refuseDoublyFlaggedPrimary(nestedIdentities.created);

				const [onlyIdentity, ...otherIdentities] = nestedIdentities.created;

				if (otherIdentities.length === 0) {
					onlyIdentity!.primary = true;
				}
				else if (!nestedIdentities.created.some(({ primary }) => primary)) {
					throw new InvalidPayloadError({ reason: UNFLAGGED_ACCOUNT_REASON });
				}
			}

			// Point 11 A: the nested UserIdentitiesService checks the addresses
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
				this.refuseNonAdminIdentityCreate(nestedIdentities.created);

				// 102 B: the stored rows' flags are checked by the identities' update
				refuseDoublyFlaggedPrimary([
					...nestedIdentities.created,
					...nestedIdentities.updated,
				]);

				if (this.accountability !== null) {
					refuseUncreatableIdentityKeys(nestedIdentities.created);
				}

				// Rule 16 A: the nested UserIdentitiesService refuses a non-boolean
				// primary, an address held or invalid, and the last identity's delete
				await this.refuseForeignNestedIdentities(keys, nestedIdentities);

				// One address can belong to one user only, across every key.
				const addedValues = toEmailIdentityValues(nestedIdentities.created);

				if (keys.length > 1 && addedValues.length > 0) {
					throw new RecordNotUniqueError({
						collection: IDENTITIES_COLLECTION,
						field: 'value',
						value: null,
					});
				}

				if (isCredentialWrite(data)) {
					await refuseStaleReauthentication(
						this.knex,
						this.accountability,
						keys,
					);
				}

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

	/** 88 A': a non-admin's identities come from the register, login, invite */
	private refuseNonAdminIdentityCreate(
		createdIdentities: Partial<UserIdentity>[],
	): void {
		if (this.accountability !== null
			&& this.accountability.admin !== true
			&& createdIdentities.length > 0) {
			throw new InvalidPayloadError({ reason: IDENTITY_WRITE_FLOWS_REASON });
		}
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
				await this.createInvitedUser(email, role, opts);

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

	/**
	 * 88 A': a non-admin inviter's users create permission checks the role and
	 * status; the identity is written past it, which only an invite flow may.
	 */
	private async createInvitedUser(
		email: string,
		role: string,
		opts: MutationOptions,
	): Promise<void> {
		const identityRows = [{
			kind: EMAIL_IDENTITY_KIND,
			value: email,
			primary: true,
		}];

		// An admin's invite keeps its activity and revisions
		if (this.accountability === null || this.accountability.admin === true) {
			await this.createOne({
				identities: identityRows,
				role,
				status: 'invited',
			}, opts);

			return;
		}

		const permittedPayload = await processPayload({
			accountability: this.accountability,
			action: 'create',
			collection: 'directus_users',
			payload: { role, status: 'invited' },
			nested: [],
		}, { knex: this.knex, schema: this.schema });

		// 88 invite A: past the inviter's permissions, the payload checked above,
		// but under its name, so the activity and revisions say who invited; the
		// users.create hooks see the inviter with admin: true
		await new UsersService({
			knex: this.knex,
			schema: this.schema,
			accountability: { ...this.accountability, admin: true },
		}).createOne({ ...permittedPayload, identities: identityRows }, opts);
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

			await systemIdentitiesService({ knex: trx, schema: this.schema })
				.updateOne(user.emailIdentityId, { verified: true });
		});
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

		// An unlisted `email` provider closes its registration
		const settings = await readPublicRegistrationOrRefuse(
			{ knex: this.knex, schema: this.schema },
			getAuthProviders().some(
				(authProvider) => authProvider.name === EMAIL_AUTH_PROVIDER,
			)
				? env['AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION']
				: false,
		);

		const publicRegistrationRole = settings.public_registration_role;

		const hasEmailVerification = settings.public_registration_verify_email;

		const emailFilter = settings.public_registration_email_filter;
		const first_name = input.first_name ?? null;
		const last_name = input.last_name ?? null;

		const partialUser: Partial<Item> = {
			// Required fields
			identities: [{
				kind: EMAIL_IDENTITY_KIND,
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

		// 81 C: a mailed verification proves the address before the first login
		const filteredInput = {
			email: input.email,
			email_verified: hasEmailVerification,
		};

		if (emailFilter && validatePayload(emailFilter, filteredInput).length !== 0) {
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
			await systemIdentitiesService({ knex: trx, schema: this.schema })
				.updateOne(user.emailIdentityId, { verified: true });
		});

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

		// Point 16 A: a null password hashes too, the reset sets the first one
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

			await systemIdentitiesService({ knex: trx, schema: this.schema })
				.updateOne(user.emailIdentityId, { verified: true });
		});
	}

	private async clearCaches(opts?: MutationOptions) {
		await clearCachesAfterCommit(this.knex, this.cache, opts);
	}
}

export type PublicRegistrationSettings = {
	public_registration_role: string | null;
	public_registration_verify_email: boolean;
	public_registration_email_filter: Filter | null;
};

/**
 * Point 32 B, see isPublicRegistrationOpen.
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

	if (!isPublicRegistrationOpen(settings?.['public_registration'], providerFlag)) {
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
