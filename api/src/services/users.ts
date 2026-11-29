import { useEnv } from '@directus/env';
import { ForbiddenError, InvalidPayloadError, RecordNotUniqueError } from '@directus/errors';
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
import { performance } from 'node:perf_hooks';
import { clearCachesAfterCommit } from '../utils/clear-caches-after-commit.js';
import getDatabase from '../database/index.js';
import emitter from '../emitter.js';
import { useLogger } from '../logger/index.js';
import { validateRemainingAdminUsers } from '../permissions/modules/validate-remaining-admin/validate-remaining-admin-users.js';
import { createDefaultAccountability } from '../permissions/utils/create-default-accountability.js';
import { getSecret } from '../utils/get-secret.js';
import isUrlAllowed from '../utils/is-url-allowed.js';
import { verifyJWT } from '../utils/jwt.js';
import { chunk, isEmpty } from '../utils/lodash-es-used.js';
import { stall } from '../utils/stall.js';
import { transactionHoldingActions } from '../utils/transaction-holding-actions.js';
import { Url } from '../utils/url.js';
import { ItemsService } from './items.js';
import {
	fetchIdentity,
	fetchPasswordLoginIdentity,
	IDENTITIES_COLLECTION,
	PASSWORD_IDENTITY_KIND,
} from '../auth/utils/user-identities.js';
import type { UserIdentity } from '../types/index.js';
import { transaction } from '../utils/transaction.js';
import { MailService } from './mail/index.js';
import { SettingsService } from './settings.js';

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

/** The only key of an identity its owner writes after it is added */
const PATCHABLE_IDENTITY_KEYS = ['primary'];

type NestedIdentities = {
	created: Partial<UserIdentity>[];
	updated: Partial<UserIdentity>[];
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

		return {
			created: identityRows.filter((identityRow) => !('id' in identityRow)),
			updated: identityRows.filter((identityRow) => 'id' in identityRow),
		};
	}

	if (nestedPayload !== null && typeof nestedPayload === 'object') {
		return {
			created: toArray(nestedPayload['create'] ?? []),
			updated: toArray(nestedPayload['update'] ?? []),
		};
	}

	return { created: [], updated: [] };
}

function refuseIdentityRewrite(identityRows: Partial<UserIdentity>[]): void {
	if (identityRows.some((identityRow) => 'value' in identityRow)) {
		throw new InvalidPayloadError({
			reason: `An identity's "value" is never rewritten: add the new one,`
				+ ' delete the old',
		});
	}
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
	private async getUserByEmail(
		email: string,
		identityLookup: 'any' | 'password-login' = 'any',
	): Promise<{
		id: string;
		role: string;
		status: string;
		password: string;
		email: string;
		emailIdentity: string;
	} | undefined> {
		const emailIdentity = identityLookup === 'any'
			? await fetchIdentity(this.knex, PASSWORD_IDENTITY_KIND, email)
			: await fetchPasswordLoginIdentity(this.knex, email);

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
				throw new FailedValidationError({
					field: 'email',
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
		const passwords = data
			.filter((payload) => 'password' in payload && payload['password'] !== null)
			.map((payload) => payload['password']);

		const someActive = data.some((payload) => !('status' in payload) || payload['status'] === 'active');

		try {
			const createdIdentities: Partial<UserIdentity>[] = [];

			for (const payload of data) {
				this.refuseIdentityKeys(payload);

				const nestedIdentities = toNestedIdentities(payload);

				// A user not written yet holds no identity: a row naming its own id is
				// created with it, as a nested create writes a key no row holds
				const identityRows = [
					...nestedIdentities.created,
					...nestedIdentities.updated,
				];

				if (identityRows.length === 0) {
					throw new InvalidPayloadError({ reason: 'A user needs an identity' });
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

				refuseIdentityRewrite(nestedIdentities.updated);
				refuseUnpatchableIdentityKeys(nestedIdentities.updated);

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

		// Allow unauthenticated update
		const service = new UsersService({
			knex: this.knex,
			schema: this.schema,
		});

		await service.updateOne(user.id, { password, status: 'active' });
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
		const settings = await readOpenPublicRegistration(
			{ knex: this.knex, schema: this.schema },
			env['AUTH_DEFAULT_ALLOW_PUBLIC_REGISTRATION'],
		);

		const releasedHold = input.token
			? await this.verifyReleaseToken(input.token, input.email)
			: null;

		const publicRegistrationRole = settings.public_registration_role;

		const hasEmailVerification = releasedHold === null
			&& settings.public_registration_verify_email;

		const emailFilter = settings.public_registration_email_filter;
		const first_name = input.first_name ?? null;
		const last_name = input.last_name ?? null;

		const partialUser: Partial<Item> = {
			// Required fields
			identities: [{
				kind: PASSWORD_IDENTITY_KIND,
				value: input.email,
				// The mailed token proved this inbox
				verified: releasedHold !== null,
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

		if (releasedHold !== null) {
			await transaction(this.knex, async (trx) => {
				await identitiesService({ knex: trx, schema: this.schema })
					.deleteOne(releasedHold);

				await new UsersService({
					knex: trx,
					schema: this.schema,
					accountability: this.accountability,
				}).createOne(partialUser);
			});

			await stall(STALL_TIME, timeStart);
			return;
		}

		const user = await this.getUserByEmail(input.email);

		if (isEmpty(user)) {
			await this.createOne(partialUser);
		}
		// We want to be able to re-send the verification email
		else if (user.status !== ('unverified' satisfies User['status'])) {
			// Points 9 A and 1 D: an address another account holds, verified or
			// not, is never registered twice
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

	/**
	 * Point 1 D: the token a password reset mailed to an address another
	 * account holds unverified. The hold it names is dropped by the register.
	 *
	 * @returns the id of the unverified identity the register drops
	 * @throws ForbiddenError when the token isn't one, or the hold changed
	 */
	private async verifyReleaseToken(token: string, email: string): Promise<string> {
		const { identity, scope } = verifyJWT(token, getSecret()) as {
			identity: string;
			scope: string;
		};

		const heldIdentity = scope === 'release-unverified-identity'
			? await fetchIdentity(this.knex, PASSWORD_IDENTITY_KIND, email)
			: undefined;

		// A verified hold is never dropped: an admin moves it
		if (heldIdentity?.id !== identity || heldIdentity.verified) {
			throw new ForbiddenError({
				reason: 'Not a token releasing this address',
			});
		}

		return heldIdentity.id;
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

		return user.id;
	}

	async requestPasswordReset(email: string, url: string | null, subject?: string | null): Promise<void> {
		const STALL_TIME = 500;
		const timeStart = performance.now();

		if (url && isUrlAllowed(url, env['PASSWORD_RESET_URL_ALLOW_LIST']) === false) {
			throw new InvalidPayloadError({ reason: `URL "${url}" can't be used to reset passwords` });
		}

		const mailService = new MailService({
			schema: this.schema,
			knex: this.knex,
			accountability: this.accountability,
		});

		const heldIdentity = await fetchIdentity(
			this.knex,
			PASSWORD_IDENTITY_KIND,
			email,
		);

		// Point 1 D: no reset token for an address no mail proved, its holder
		// may not own it
		if (heldIdentity && !heldIdentity.verified) {
			await this.mailUnverifiedHold(mailService, heldIdentity);
			await stall(STALL_TIME, timeStart);
			return;
		}

		const user = await this.getUserByEmail(email, 'password-login');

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

	/**
	 * Mails an address held unverified the provider its account logs in with,
	 * and a token registering it to whoever reads the mail.
	 */
	private async mailUnverifiedHold(
		mailService: MailService,
		heldIdentity: UserIdentity,
	): Promise<void> {
		const otherIdentity: { kind: string } | undefined = await this.knex
			.select('kind')
			.from(IDENTITIES_COLLECTION)
			.where('user', heldIdentity.user)
			.andWhereNot('id', heldIdentity.id)
			.orderBy([
				{ column: 'primary', order: 'desc' },
				{ column: 'date_created', order: 'asc' },
				{ column: 'id', order: 'asc' },
			])
			.first();

		const loginKind = otherIdentity?.kind ?? PASSWORD_IDENTITY_KIND;

		const token = jwt.sign(
			{ identity: heldIdentity.id, scope: 'release-unverified-identity' },
			getSecret(),
			{ expiresIn: '1d', issuer: 'directus' },
		);

		mailService
			.send({
				to: heldIdentity.value,
				subject: 'Password Reset Request',
				text: `This address logs in with ${JSON.stringify(loginKind)}.\n`
					+ `Not yours? Register it: ${token}`,
			})
			.catch((error) => {
				logger.error(error, `Could not send unverified address mail`);
			});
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

		const user = await this.getUserByEmail(email, 'password-login');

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

		// Allow unauthenticated update
		const service = new UsersService({
			knex: this.knex,
			schema: this.schema,
			accountability: {
				...(this.accountability ?? createDefaultAccountability()),
				admin: true, // We need to skip permissions checks for the update call below
			},
		});

		await service.updateOne(user.id, { password, status: 'active' }, opts);
	}

	/**
	 * Point 6 C: adds a password identity to the account, unverified and not
	 * primary, and mails the address a token verifying it.
	 *
	 * @returns the id of the identity added
	 */
	async addPasswordIdentity(userId: string, emailAddress: string): Promise<string> {
		await this.checkPasswordIdentityValues([
			{ kind: PASSWORD_IDENTITY_KIND, value: emailAddress },
		]);

		const identityId = await identitiesService({
			knex: this.knex,
			schema: this.schema,
		}).createOne({
			user: userId,
			kind: PASSWORD_IDENTITY_KIND,
			value: emailAddress,
			verified: false,
			primary: false,
		}) as string;

		const token = jwt.sign(
			{ identity: identityId, scope: 'identity-verification' },
			getSecret(),
			{
				expiresIn: env['EMAIL_VERIFICATION_TOKEN_TTL'] as StringValue | number,
				issuer: 'directus',
			},
		);

		// OPEN(#772): the route the token is sent back to, to verify the address
		new MailService({ schema: this.schema, knex: this.knex, accountability: null })
			.send({
				to: emailAddress,
				subject: 'Verify your email address',
				text: `Verify this address: ${token}`,
			})
			.catch((error) => {
				logger.error(error, `Could not send address verification mail`);
			});

		return identityId;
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
		refuseIdentityRewrite([data]);
		refuseUnpatchableIdentityKeys([data]);

		await transaction(this.knex, async (trx) => {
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

			await service.updateOne(identityId, { primary: Boolean(data.primary) });
		});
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
export async function readOpenPublicRegistration(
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
