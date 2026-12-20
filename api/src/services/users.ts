import { useEnv } from '@directus/env';
import {
	ErrorCode,
	ForbiddenError,
	InvalidPayloadError,
	isDirectusError,
	RecordNotUniqueError,
} from '@directus/errors';
import type {
	AbstractServiceOptions,
	Accountability,
	ActionEventParams,
	Filter,
	Item,
	MutationOptions,
	PrimaryKey,
	RegisterUserInput,
	SchemaOverview,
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
import { verifyJWT } from '../utils/jwt.js';
import { chunk, isEmpty, isNil } from '../utils/lodash-es-used.js';
import { refuseMaskedSecrets, USER_SECRET_FIELDS } from '../utils/masked-secrets.js';
import { stall } from '../utils/stall.js';
import { transactionHoldingActions } from '../utils/transaction-holding-actions.js';
import { Url } from '../utils/url.js';
import {
	isUrlAllowedOrUserPage,
	toUserPageUrl,
} from '../utils/user-page-url.js';
import { settleAccountRows } from './account-rows-import.js';
import { emitActionEvents, ItemsService } from './items.js';
import {
	spendAccountAttempt,
} from '../auth/utils/account-attempts-limiter.js';
import { AddressOnOtherAccountError } from '../auth/utils/address-errors.js';
import {
	listAccountProviders,
	listOtherLogins,
	signAddressVerification,
	signAddressProof,
} from '../auth/utils/address-tokens.js';
import { refuseUnmailableDomain } from '../auth/utils/mail-domain.js';
import {
	describeProviders,
	listPasswordProviderNames,
} from '../auth/utils/provider-labels.js';
import {
	writeProvenAddress,
	type AddressWriteContext,
} from '../auth/utils/proven-addresses.js';
import {
	EMAILS_COLLECTION,
	fetchEmailByAddress,
	fetchContactEmail,
	isAddressProven,
	type StoredUserEmail,
} from '../auth/utils/user-emails.js';
import {
	IDENTITIES_COLLECTION,
	MAIL_LINK_IDENTITY_KIND,
} from '../auth/utils/user-identities.js';
import { PRIMARY_IDENTITY_FIELDS } from '../utils/primary-identity-fields.js';
import { MailService } from './mail/index.js';
import {
	pickMailLanguage,
	pickSavedMailLanguage,
	readTemplateLanguage,
	type MailLanguage,
} from './mail/language.js';
import { SettingsService } from './settings.js';
import { recordAuthEvents } from './auth-events.js';
import {
	EMAIL_WRITE_FLOWS_REASON,
	refuseDoublyFlaggedContact,
	refuseNonBooleanContact,
	refuseContactUnflag,
	refuseUnpatchableEmailKeys,
	refuseVerificationKeys,
	systemEmailsService,
	UNFLAGGED_ACCOUNT_REASON,
} from './user-emails.js';
import {
	IDENTITY_WRITE_FLOWS_REASON,
	refuseIdentityWrite,
} from './user-identities.js';
import { refuseStaleReauthentication } from '../auth/utils/reauthentication.js';

const env = useEnv();
const logger = useLogger();

// Bounds the bind parameters of one update and the rows one cache snapshot holds.
const UNLINK_CHUNK_SIZE = 10_000;

/** 309 A: the mailed reset proves the inbox, as the sign-up link would */
const RESETTABLE_STATUSES = ['active', 'unverified'];

/** The keys `directus_users` held before identities: written as identities now */
const IDENTITY_PAYLOAD_KEYS = [
	'email',
	'provider',
	'external_identifier',
	'auth_data',
] as const;

const NESTED_ALIASES = {
	emails: {
		collection: EMAILS_COLLECTION,
		rowName: 'address',
		writeFlowsReason: EMAIL_WRITE_FLOWS_REASON,
	},
	identities: {
		collection: IDENTITIES_COLLECTION,
		rowName: 'identity',
		writeFlowsReason: IDENTITY_WRITE_FLOWS_REASON,
	},
} as const;

type NestedAlias = keyof typeof NESTED_ALIASES;

const NESTED_ALIAS_NAMES = Object.keys(NESTED_ALIASES) as NestedAlias[];

type NestedRows = {
	created: Partial<Item>[];
	updated: Partial<Item>[];
	/** The existing rows the payload names, by id: each is linked to the user */
	namedIds: PrimaryKey[];
};

/**
 * The address or identity rows a users payload writes nested, in either o2m
 * shape: an array (a row with an `id` is updated) or
 * `{ create, update, delete }`.
 */
function toNestedRows(data: Partial<Item>, nestedAlias: NestedAlias): NestedRows {
	const nestedPayload = data[nestedAlias];

	if (Array.isArray(nestedPayload)) {
		const nestedRows = nestedPayload.filter((nestedRow) => {
			return nestedRow !== null && typeof nestedRow === 'object';
		});

		const updatedRows = nestedRows.filter(({ id }) => !isNil(id));

		const keptIds = nestedPayload.filter((nestedRow) => {
			return typeof nestedRow === 'string' || typeof nestedRow === 'number';
		});

		return {
			created: nestedRows.filter(({ id }) => isNil(id)),
			updated: updatedRows,
			namedIds: [...keptIds, ...updatedRows.map((nestedRow) => nestedRow.id)],
		};
	}

	if (nestedPayload !== null && typeof nestedPayload === 'object') {
		const updatedRows: Partial<Item>[] = toArray(nestedPayload['update'] ?? []);

		return {
			created: toArray(nestedPayload['create'] ?? []),
			updated: updatedRows,
			namedIds: updatedRows.map((nestedRow) => nestedRow['id']),
		};
	}

	return { created: [], updated: [], namedIds: [] };
}

/**
 * 157 A checked: a write that sets or clears the password or the static token
 * (314 A), or adds or removes an address or an identity. An array of rows
 * replaces the set, so it may remove one; an `update` alone only flags the
 * contact address.
 */
function isCredentialWrite(data: Partial<Item>): boolean {
	return data['password'] !== undefined
		|| data['token'] !== undefined
		|| NESTED_ALIAS_NAMES.some((nestedAlias) => {
			const nestedPayload = data[nestedAlias];

			if (nestedPayload === null || typeof nestedPayload !== 'object') {
				return false;
			}

			return Array.isArray(nestedPayload)
				|| toArray(nestedPayload['create'] ?? []).length > 0
				|| toArray(nestedPayload['delete'] ?? []).length > 0;
		});
}

/**
 * 247 C: a nested create takes the columns of its row, the account aside, which
 * holds it.
 */
function refuseUncreatableKeys(
	schema: SchemaOverview,
	nestedAlias: NestedAlias,
	createdRows: Partial<Item>[],
): void {
	if (nestedAlias === 'emails') {
		refuseVerificationKeys(createdRows);
	}

	const { collection, rowName } = NESTED_ALIASES[nestedAlias];
	const { fields } = schema.collections[collection]!;

	const refusedKey = createdRows.flatMap(Object.keys).find((rowKey) => {
		return rowKey === 'user' || (fields[rowKey]?.alias ?? true);
	});

	if (refusedKey !== undefined) {
		throw new InvalidPayloadError({
			reason: `A new ${rowName} takes no ${JSON.stringify(refusedKey)}`,
		});
	}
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
		language: string | null;
		email: string;
		emailVerified: boolean;
		emailContact: boolean;
	} | undefined> {
		const addressRow = await fetchEmailByAddress(this.knex, email);

		if (!addressRow) {
			return undefined;
		}

		const user = await this.knex
			.select('id', 'role', 'status', 'password', 'language')
			.from('directus_users')
			.where('id', addressRow.user)
			.first();

		return user && {
			...user,
			email: addressRow.address,
			emailVerified: await isAddressProven(this.knex, addressRow.id),
			emailContact: Boolean(addressRow.contact),
		};
	}

	/**
	 * The keys `directus_users` held before identities are refused, never
	 * silently dropped: the address or the identity is written itself, nested or
	 * by its own endpoints.
	 *
	 * @throws InvalidPayloadError
	 */
	private refuseIdentityKeys(data: Partial<Item>): void {
		const identityKey = IDENTITY_PAYLOAD_KEYS
			.find((payloadKey) => payloadKey in data);

		if (identityKey !== undefined) {
			const writtenKey = identityKey === 'email'
				? 'emails'
				: 'identities';

			throw new InvalidPayloadError({
				reason: `Users have no ${JSON.stringify(identityKey)} field: write`
					+ ` ${JSON.stringify(writtenKey)} instead`,
			});
		}

		const computedField = PRIMARY_IDENTITY_FIELDS
			.find((fieldName) => fieldName in data);

		if (computedField !== undefined) {
			throw new InvalidPayloadError({
				reason: `${JSON.stringify(computedField)} of`
					+ ` ${JSON.stringify(this.collection)} is computed from the`
					+ ' addresses and the identities: write those instead',
			});
		}
	}

	/**
	 * Point 28 A: a row a users payload names by id is linked to that user, so
	 * a row of another account would move to it. 101 A: the account's contact
	 * address stays flagged.
	 *
	 * @throws ForbiddenError naming the first row the users don't hold
	 * @throws InvalidPayloadError naming the contact address the payload unflags
	 */
	private async refuseForeignNestedRows(
		keys: PrimaryKey[],
		nestedAlias: NestedAlias,
		nestedRows: NestedRows,
	): Promise<void> {
		if (nestedRows.namedIds.length === 0) {
			return;
		}

		const { collection, rowName } = NESTED_ALIASES[nestedAlias];

		const namedRows: { id: string; user: string; contact?: boolean }[]
			= await this.knex
				.select('*')
				.from(collection)
				.whereIn('id', nestedRows.namedIds);

		// One row named for several users would end up on the last of them
		// A uuid key matches its row whatever its case, as Postgres reads it
		const ownedIds = keys.length === 1
			? namedRows
				.filter((namedRow) => {
					return namedRow.user.toLowerCase() === String(keys[0]).toLowerCase();
				})
				.map((namedRow) => namedRow.id.toLowerCase())
			: [];

		const foreignId = nestedRows.namedIds.find((namedId) => {
			return !ownedIds.includes(String(namedId).toLowerCase());
		});

		if (foreignId !== undefined) {
			throw new ForbiddenError({
				reason: `The ${rowName} ${JSON.stringify(foreignId)} isn't one of the`
					+ ' account\'s',
			});
		}

		const flagsAnother = [...nestedRows.created, ...nestedRows.updated]
			.some((nestedRow) => nestedRow['contact'] === true);

		// 102 B: the address the payload flags takes the flag over
		if (nestedAlias === 'emails' && !flagsAnother) {
			// Read unlocked before the users' transaction: an address flagged contact
			// meanwhile is unflagged by this write, leaving the account none
			refuseContactUnflag(
				namedRows as StoredUserEmail[],
				nestedRows.updated as Partial<StoredUserEmail>[],
			);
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
			: toUserPageUrl('USER_ACCEPT_INVITE_URL', ['admin', 'accept-invite']))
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

		const settledRows = [...data];

		try {
			for (const [payloadIndex, sentPayload] of data.entries()) {
				refuseMaskedSecrets([sentPayload], USER_SECRET_FIELDS);

				const payload = this.accountability?.admin === true
					? await settleAccountRows(this, sentPayload, {
						key: sentPayload['id'] ?? undefined,
						isNew: true,
					})
					: sentPayload;

				settledRows[payloadIndex] = payload;

				this.refuseIdentityKeys(payload);

				for (const nestedAlias of NESTED_ALIAS_NAMES) {
					const { rowName } = NESTED_ALIASES[nestedAlias];
					const nestedRows = toNestedRows(payload, nestedAlias);

					// A row named by id is linked to the new user, whoever holds it
					if (nestedRows.namedIds.length > 0) {
						throw new InvalidPayloadError({
							reason: `A new account can't name the ${rowName}`
								+ ` ${JSON.stringify(nestedRows.namedIds[0])} by its id`,
						});
					}

					this.refuseNonAdminRowCreate(nestedAlias, nestedRows.created);

					// The api's own logic writes with no accountability and stores the
					// SSO fields of a registered identity
					if (this.accountability !== null) {
						refuseUncreatableKeys(
							this.schema,
							nestedAlias,
							nestedRows.created,
						);
					}
				}

				const createdEmails = toNestedRows(payload, 'emails').created;

				const createdIdentities = toNestedRows(payload, 'identities').created;

				refuseNonBooleanContact(createdEmails);

				if (createdEmails.length === 0 && createdIdentities.length === 0) {
					throw new InvalidPayloadError({
						reason: 'A user needs an address or an identity',
					});
				}

				// 102 B: a new account's addresses hold one flagged contact
				refuseDoublyFlaggedContact(createdEmails);

				if (createdEmails.length === 1) {
					createdEmails[0]!['contact'] = true;
				}
				else if (createdEmails.length > 1
					&& !createdEmails.some((createdEmail) => createdEmail['contact'])) {
					throw new InvalidPayloadError({ reason: UNFLAGGED_ACCOUNT_REASON });
				}
			}

			// Point 11 A: the nested UserEmailsService checks the addresses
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
		// per email if done in `createOne`. Its nested addresses and identities are
		// written in the transaction of the users rows.
		return await new ItemsService(this.collection, {
			schema: this.schema,
			accountability: this.accountability,
			knex: this.knex,
		}).createMany(settledRows, opts);
	}

	/**
	 * Update users in groups, each group one change applied to the keys it names.
	 * Every update entrypoint funnels through here.
	 */
	override async updateGroups(
		groups: UpdateGroup<Item>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		const settledGroups = [...groups];

		for (const [groupIndex, { data: sentData, keys }] of groups.entries()) {
			try {
				refuseMaskedSecrets([sentData], USER_SECRET_FIELDS);

				// One row named for several users is refused below
				const data = this.accountability?.admin === true && keys.length === 1
					? await settleAccountRows(this, sentData, {
						key: keys[0]!,
						isNew: false,
					})
					: sentData;

				settledGroups[groupIndex] = { keys, data };

				this.refuseIdentityKeys(data);

				const nestedEmails = toNestedRows(data, 'emails');

				refuseUnpatchableEmailKeys(nestedEmails.updated);
				refuseIdentityWrite(toNestedRows(data, 'identities').updated);

				// 102 B: the stored rows' flags are checked by the addresses' update
				refuseDoublyFlaggedContact([
					...nestedEmails.created,
					...nestedEmails.updated,
				]);

				for (const nestedAlias of NESTED_ALIAS_NAMES) {
					const nestedRows = toNestedRows(data, nestedAlias);

					this.refuseNonAdminRowCreate(nestedAlias, nestedRows.created);

					if (this.accountability !== null) {
						refuseUncreatableKeys(
							this.schema,
							nestedAlias,
							nestedRows.created,
						);
					}

					// Rule 16 A: the nested services refuse a non-boolean contact, an
					// address held or invalid, and the last row's delete
					await this.refuseForeignNestedRows(keys, nestedAlias, nestedRows);
				}

				// One address can belong to one user only, across every key.
				if (keys.length > 1 && nestedEmails.created.length > 0) {
					throw new RecordNotUniqueError({
						collection: EMAILS_COLLECTION,
						field: 'address',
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

		return await super.updateGroups(settledGroups, opts);
	}

	/** 88 A': a non-admin's rows come from the register, login, invite */
	private refuseNonAdminRowCreate(
		nestedAlias: NestedAlias,
		createdRows: Partial<Item>[],
	): void {
		if (this.accountability !== null
			&& this.accountability.admin !== true
			&& createdRows.length > 0) {
			throw new InvalidPayloadError({
				reason: NESTED_ALIASES[nestedAlias].writeFlowsReason,
			});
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
			if (
				url
				&& isUrlAllowedOrUserPage(
					url,
					env['USER_INVITE_URL_ALLOW_LIST'],
					'USER_ACCEPT_INVITE_URL',
				) === false
			) {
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
				const mailLanguage = await readTemplateLanguage(
					'user-invitation',
					pickMailLanguage(user?.language),
				);

				const subjectLine = subject ?? {
					en: "You've been invited",
					fr: 'Vous avez reçu une invitation',
				}[mailLanguage];

				mailService
					.send({
						to: user?.email ?? email,
						subject: subjectLine,
						template: {
							name: 'user-invitation',
							language: mailLanguage,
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
	 * status; the address is written past it, which only an invite flow may.
	 */
	private async createInvitedUser(
		email: string,
		role: string,
		opts: MutationOptions,
	): Promise<void> {
		const addressRows = [{ address: email, contact: true }];

		// An admin's invite keeps its activity and revisions
		if (this.accountability === null || this.accountability.admin === true) {
			await this.createOne({
				emails: addressRows,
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
		}).createOne({ ...permittedPayload, emails: addressRows }, opts);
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

		const heldActionEvents: ActionEventParams[] = [];

		const bypassEmitAction = (actionEvent: ActionEventParams) => {
			heldActionEvents.push(actionEvent);
		};

		// One transaction: the mailed token proved the invited address
		await transactionHoldingActions(this.knex, heldActionEvents, async (trx) => {
			// Allow unauthenticated update
			const service = new UsersService({
				knex: trx,
				schema: this.schema,
			});

			await service.updateOne(
				user.id,
				{ password, status: 'active' },
				{ bypassEmitAction },
			);

			await writeProvenAddress(
				{
					knex: trx,
					schema: this.schema,
					requester: {
						user: user.id,
						ip: this.accountability?.ip ?? null,
					},
					bypassEmitAction,
				},
				user.id,
				user.email,
				MAIL_LINK_IDENTITY_KIND,
			);
		});

		await emitActionEvents(heldActionEvents, {});
	}

	async registerUser(input: RegisterUserInput, requesterIp: string | null = null) {
		if (
			input.verification_url &&
			isUrlAllowedOrUserPage(
				input.verification_url,
				env['USER_REGISTER_URL_ALLOW_LIST'],
				'USER_VERIFY_EMAIL_URL',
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
			emails: [{ address: input.email, contact: true }],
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

		try {
			// 184.1 A: before the address is read, so a refused password tells
			// nothing of who holds it
			await this.checkPasswordPolicy([input.password]);
			await refuseUnmailableDomain(input.email);
		}
		catch (error) {
			await stall(STALL_TIME, timeStart);
			throw error;
		}

		const user = await this.getUserByEmail(input.email);
		let registeredUserId = user?.id;

		if (user === undefined) {
			const heldActionEvents: ActionEventParams[] = [];

			const bypassEmitAction = (actionEvent: ActionEventParams) => {
				heldActionEvents.push(actionEvent);
			};

			const createUser = async (trx: Knex) => {
				const createdId = await new UsersService({
					knex: trx,
					schema: this.schema,
					accountability: this.accountability,
				}).createOne(partialUser, { bypassEmitAction }) as string;

				await recordAuthEvents({
					knex: trx,
					schema: this.schema,
					requester: { user: createdId, ip: requesterIp },
					bypassEmitAction,
				}, [{
					event: 'address_register',
					address: input.email,
					to_user: createdId,
				}]);

				return createdId;
			};

			registeredUserId = await transactionHoldingActions(
				this.knex,
				heldActionEvents,
				createUser,
			);

			await emitActionEvents(heldActionEvents, {});
		}
		// We want to be able to re-send the verification email
		else if (user.status !== ('unverified' satisfies User['status'])) {
			// 184.1 A: the answer of a free address, its holder is told by mail
			if (hasEmailVerification && user.emailVerified) {
				await this.mailHeldAddress(user);
				await stall(STALL_TIME, timeStart);

				return;
			}

			// Point 9 A, 184.2 A: an address another account holds, verified or
			// not, is never registered twice
			await stall(STALL_TIME, timeStart);

			throw new RecordNotUniqueError({
				collection: EMAILS_COLLECTION,
				field: 'address',
				value: null,
			});
		}

		if (hasEmailVerification) {
			const mailService = new MailService(serviceOptions);

			const mailLanguage = await readTemplateLanguage(
				'user-registration',
				pickMailLanguage(user?.language),
			);

			const token = signAddressVerification({
				user: registeredUserId!,
				address: input.email,
				flow: 'sign-up',
			});

			const verificationUrl = (
				input.verification_url
					? new Url(input.verification_url)
					: toUserPageUrl('USER_VERIFY_EMAIL_URL', ['admin', 'verify-email'])
			)
				.setQuery('token', token)
				.toString();

			mailService
				.send({
					to: input.email,
					subject: {
						en: 'Verify your email address',
						fr: 'Vérifiez votre adresse e-mail',
					}[mailLanguage],
					template: {
						name: 'user-registration',
						language: mailLanguage,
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

	/**
	 * 184.1 A: someone signed up with the verified address of an account. The
	 * answer tells nothing, so neither does a mail left unsent.
	 */
	private async mailHeldAddress(addressHolder: {
		id: string;
		email: string;
		language: string | null;
	}): Promise<void> {
		try {
			await spendAccountAttempt(
				{ knex: this.knex, schema: this.schema },
				'address-mail',
				addressHolder.email.toLowerCase(),
			);
		}
		catch (error) {
			logger.warn(error, 'Account mail of a registered address not sent');

			return;
		}

		const accountProviders = await listAccountProviders(
			this.knex,
			addressHolder.id,
		);

		// 320 A: an account left without a login sets a password
		const mailedPageUrl = accountProviders.length > 0
			? toUserPageUrl('USER_LOGIN_URL', ['admin', 'login'])
			: toUserPageUrl('USER_RESET_PASSWORD_URL', ['admin', 'reset-password']);

		const mailLanguage = await readTemplateLanguage(
			'user-registration-held',
			pickSavedMailLanguage(addressHolder.language),
		);

		new MailService({ schema: this.schema, knex: this.knex, accountability: null })
			.send({
				to: addressHolder.email,
				subject: {
					en: 'You already have an account',
					fr: 'Vous avez déjà un compte',
				}[mailLanguage],
				template: {
					name: 'user-registration-held',
					language: mailLanguage,
					data: {
						url: mailedPageUrl.toString(),
						providers: describeProviders(accountProviders, mailLanguage),
					},
				},
			})
			.catch((error) => {
				logger.error(error, 'Could not send the account mail');
			});
	}

	async requestPasswordReset(email: string, url: string | null, subject?: string | null): Promise<void> {
		const STALL_TIME = 500;
		const timeStart = performance.now();

		if (
			url
			&& isUrlAllowedOrUserPage(
				url,
				env['PASSWORD_RESET_URL_ALLOW_LIST'],
				'USER_RESET_PASSWORD_URL',
			) === false
		) {
			throw new InvalidPayloadError({
				reason: `URL "${url}" can't be used to reset passwords`,
			});
		}

		const mailService = new MailService({
			schema: this.schema,
			knex: this.knex,
			accountability: this.accountability,
		});

		const typedUser = await this.getUserByEmail(email);

		if (!typedUser || !RESETTABLE_STATUSES.includes(typedUser.status)) {
			await stall(STALL_TIME, timeStart);
			throw new ForbiddenError({
				reason: 'Inactive user',
			});
		}

		try {
			await spendAccountAttempt(
				{ knex: this.knex, schema: this.schema },
				'password-reset',
				typedUser.id,
			);
		}
		catch (error) {
			await stall(STALL_TIME, timeStart);

			throw error;
		}

		const toResetPageUrl = (pageQuery: Record<string, string>) => {
			const resetPageUrl = url
				? new Url(url)
				: toUserPageUrl('USER_RESET_PASSWORD_URL', ['admin', 'reset-password']);

			for (const [queryName, queryValue] of Object.entries(pageQuery)) {
				resetPageUrl.setQuery(queryName, queryValue);
			}

			return resetPageUrl.toString();
		};

		const mailLanguage = pickMailLanguage(typedUser.language);

		if (!typedUser.emailContact && !typedUser.emailVerified) {
			await this.mailNewAccount(
				mailService,
				typedUser,
				toResetPageUrl,
				mailLanguage,
			);
		}

		// 310 A: the token goes to the contact address only, whichever was typed.
		// Point 1 A: an unverified one gets it too, the reset proves its inbox
		const user = typedUser.emailContact
			? typedUser
			: await this.withContactEmail(typedUser);

		if (!user) {
			await stall(STALL_TIME, timeStart);
			throw new ForbiddenError({
				reason: 'The account has no contact address',
			});
		}

		// Point 16 A: a null password hashes too, the reset sets the first one
		const payload = { email: user.email, scope: 'password-reset', hash: getSimpleHash('' + user.password) };

		// 327 B: display only. Who reads the mail of an unverified address may not
		// own the account: no other address goes there
		const otherLogins = user.emailVerified
			? await listOtherLogins(this.knex, user.id)
			: [];

		const token = jwt.sign(
			{ ...payload, ...otherLogins.length > 0 && { otherLogins } },
			getSecret(),
			{ expiresIn: '1d', issuer: 'directus' },
		);

		const mailTemplate = user.emailVerified
			? {
				name: 'password-reset',
				language: await readTemplateLanguage('password-reset', mailLanguage),
				data: { url: toResetPageUrl({ token }), email: user.email },
			}
			: await this.describeUnverifiedReset(
				user,
				token,
				toResetPageUrl,
				mailLanguage,
			);

		const subjectLine = subject
			? subject
			: {
				en: 'Password Reset Request',
				fr: 'Demande de réinitialisation du mot de passe',
			}[mailTemplate.language];

		mailService
			.send({
				to: user.email,
				subject: subjectLine,
				template: mailTemplate,
			})
			.catch((error) => {
				logger.error(error, `Could not send password reset mail`);
			});

		await stall(STALL_TIME, timeStart);
	}

	/** The account, read by its contact address instead of the typed one */
	private async withContactEmail<
		T extends { id: string; email: string; emailVerified: boolean },
	>(account: T): Promise<T | undefined> {
		const contactRow = await fetchContactEmail(this.knex, account.id);

		return contactRow && {
			...account,
			email: contactRow.address,
			emailVerified: await isAddressProven(this.knex, contactRow.id),
		};
	}

	/**
	 * 310 A: the reset of a secondary address nobody proved goes to the contact
	 * one, so whoever typed theirs gets the new account of 187 A alone.
	 */
	private async mailNewAccount(
		mailService: MailService,
		addressHolder: { id: string; email: string },
		toResetPageUrl: (pageQuery: Record<string, string>) => string,
		mailLanguage: MailLanguage,
	): Promise<void> {
		const newAccountUrl = await this.signNewAccountUrl(
			addressHolder,
			toResetPageUrl,
		);

		if (newAccountUrl === '') {
			return;
		}

		const newAccountMailLanguage = await readTemplateLanguage(
			'password-reset-new-account',
			mailLanguage,
		);

		mailService
			.send({
				to: addressHolder.email,
				subject: {
					en: 'Open a new account',
					fr: 'Ouvrir un nouveau compte',
				}[newAccountMailLanguage],
				template: {
					name: 'password-reset-new-account',
					language: newAccountMailLanguage,
					data: { url: newAccountUrl, email: addressHolder.email },
				},
			})
			.catch((error) => {
				logger.error(error, 'Could not send new account mail');
			});
	}

	/**
	 * The page opening a new account with the address, empty when public
	 * registration would refuse it.
	 */
	private async signNewAccountUrl(
		addressHolder: { id: string; email: string },
		toResetPageUrl: (pageQuery: Record<string, string>) => string,
	): Promise<string> {
		if (!await this.canRegisterAddress(addressHolder.email)) {
			return '';
		}

		return toResetPageUrl({
			proof: signAddressProof({
				address: addressHolder.email,
				providers: await listAccountProviders(this.knex, addressHolder.id),
				canRegister: true,
			}, '1d'),
		});
	}

	/**
	 * The reset mail of an address nobody proved: the account may be someone
	 * else's. 187 A: a password account is reset, or the address opens a new
	 * account. 173.3 A: an account with another login is never reset before
	 * that login, which verifies the address.
	 */
	private async describeUnverifiedReset(
		user: { id: string; email: string },
		resetToken: string,
		toResetPageUrl: (pageQuery: Record<string, string>) => string,
		mailLanguage: MailLanguage,
	): Promise<{
		name: string;
		language: MailLanguage;
		data: Record<string, string>;
	}> {
		const otherProviders = await this.listOtherProviders(user.id);

		const newAccountUrl = await this.signNewAccountUrl(user, toResetPageUrl);

		if (otherProviders.length === 0) {
			return {
				name: 'password-reset-unverified',
				language: await readTemplateLanguage(
					'password-reset-unverified',
					mailLanguage,
				),
				data: {
					url: toResetPageUrl({ token: resetToken }),
					email: user.email,
					newAccountUrl,
				},
			};
		}

		const verifyToken = signAddressVerification({
			user: user.id,
			address: user.email,
			flow: 'sign-up',
		});

		const loginMailLanguage = await readTemplateLanguage(
			'password-reset-login',
			mailLanguage,
		);

		return {
			name: 'password-reset-login',
			language: loginMailLanguage,
			data: {
				url: toResetPageUrl({ verify: verifyToken, token: resetToken }),
				email: user.email,
				newAccountUrl,
				providers: describeProviders(otherProviders, loginMailLanguage),
			},
		};
	}

	/** Whether the proven address could sign up with a password */
	private async canRegisterAddress(address: string): Promise<boolean> {
		try {
			await readAddressRegistrationOrRefuse(
				{ knex: this.knex, schema: this.schema },
				address,
				env['AUTH_EMAIL_ALLOW_PUBLIC_REGISTRATION'],
			);

			return true;
		}
		catch (error) {
			if (isDirectusError(error, ErrorCode.Forbidden)) { // bb-unit-only: a database failure
				return false;
			}

			throw error; // bb-unit-only: a database failure
		}
	}

	/** The providers the account logs in with, the password one aside */
	private async listOtherProviders(userId: string): Promise<string[]> {
		const passwordProviders = listPasswordProviderNames();

		return (await listAccountProviders(this.knex, userId))
			.filter((providerName) => !passwordProviders.includes(providerName));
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

		if (!user || !RESETTABLE_STATUSES.includes(user.status)) {
			throw new ForbiddenError({
				reason: 'Inactive user',
			});
		}

		// 310 A: an address mailed the token may be contact no more
		if (!user.emailContact || hash !== getSimpleHash(`${user.password}`)) {
			throw new ForbiddenError({
				reason: 'Bad user credentials',
			});
		}

		const otherProviders = user.emailVerified
			? []
			: await this.listOtherProviders(user.id);

		// 173.3 A: another login was added since the mail, it goes first
		if (otherProviders.length > 0) {
			const canRegister = await this.canRegisterAddress(user.email);

			throw new AddressOnOtherAccountError({
				address: user.email,
				providers: otherProviders,
				canRegister,
				resetRefused: true,
				proof: signAddressProof({
					address: user.email,
					providers: otherProviders,
					canRegister,
				}, '1d'),
			});
		}

		const heldActionEvents: ActionEventParams[] = [];

		const bypassEmitAction = (actionEvent: ActionEventParams) => {
			heldActionEvents.push(actionEvent);
		};

		// One transaction: the mailed token proved the address it reset
		await transactionHoldingActions(this.knex, heldActionEvents, async (trx) => {
			// Allow unauthenticated update
			const service = new UsersService({
				knex: trx,
				schema: this.schema,
				accountability: {
					...(this.accountability ?? createDefaultAccountability()),
					admin: true, // We need to skip permissions checks for the update call below
				},
			});

			// 325 A: the update would keep the caller's session, squatted too
			if (!user.emailVerified) {
				delete service.accountability?.session;
			}

			await service.updateOne(
				user.id,
				{ password, status: 'active' },
				{ ...opts, bypassEmitAction },
			);

			const addressContext = {
				knex: trx,
				schema: this.schema,
				requester: {
					user: user.id,
					ip: this.accountability?.ip ?? null,
				},
				bypassEmitAction,
			};

			if (!user.emailVerified) {
				await removeSquattedAccess(
					addressContext,
					service.accountability,
					user,
				);
			}

			await writeProvenAddress(
				addressContext,
				user.id,
				user.email,
				MAIL_LINK_IDENTITY_KIND,
			);
		});

		await emitActionEvents(heldActionEvents, {});
	}

	private async clearCaches(opts?: MutationOptions) {
		await clearCachesAfterCommit(this.knex, this.cache, opts);
	}
}

/**
 * 325 A: whoever opened an account nobody proved may hold other ways in. The
 * first proof of its contact address removes them: the static token, the other
 * addresses and, with them, their identities (301 A). The TFA secret stays
 * (328 A): the owner of a migrated account set it, and the inbox alone would
 * get past it.
 */
async function removeSquattedAccess(
	context: AddressWriteContext,
	accountability: Accountability | null,
	user: { id: string; email: string },
): Promise<void> {
	const { knex, schema, bypassEmitAction } = context;

	// Past UsersService: a token write asks for a fresh proof (314 A), and the
	// mailed link is the proof here
	await new ItemsService('directus_users', { knex, schema, accountability })
		.updateOne(
			user.id,
			{ token: null },
			{ bypassEmitAction },
		);

	await systemEmailsService(context).deleteByQuery(
		{
			filter: {
				user: { _eq: user.id },
				address: { _neq: user.email },
			},
			limit: -1,
		},
		{ bypassLimits: true, bypassEmitAction },
	);
}

export type PublicRegistrationSettings = {
	public_registration_role: string | null;
	public_registration_verify_email: boolean;
	public_registration_email_filter: Filter | null;
};

/**
 * The registration of a proven address, under the provider's flag.
 *
 * @throws ForbiddenError when registration is closed for that provider, or
 * the address fails `public_registration_email_filter`
 */
export async function readAddressRegistrationOrRefuse(
	context: { knex: Knex; schema: AbstractServiceOptions['schema'] },
	address: string,
	providerFlag: unknown,
): Promise<PublicRegistrationSettings> {
	const settings = await readPublicRegistrationOrRefuse(context, providerFlag);
	const emailFilter = settings.public_registration_email_filter;

	if (emailFilter && validatePayload(
		emailFilter,
		{ email: address, email_verified: true },
	).length !== 0) {
		throw new ForbiddenError({ reason: 'Invalid payload' });
	}

	return settings;
}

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
