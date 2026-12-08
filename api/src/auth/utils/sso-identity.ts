import {
	ErrorCode,
	ForbiddenError,
	InvalidCredentialsError,
	InvalidProviderError,
	isDirectusError,
	RecordNotUniqueError,
	UserSuspendedError,
} from '@directus/errors';
import type { SchemaOverview } from '@directus/types';
import { validatePayload } from '@directus/utils';
import type { Knex } from 'knex';
import { getCache } from '../../cache.js';
import emitter from '../../emitter.js';
import { useLogger } from '../../logger/index.js';
import { UserIdentitiesService } from '../../services/user-identities.js';
import {
	readPublicRegistrationOrRefuse,
	UsersService,
} from '../../services/users.js';
import type { IdentityLookupOptions, UserIdentity } from '../../types/index.js';
import { omit } from '../../utils/lodash-es-used.js';
import {
	flushResponseCacheAfterCommit,
} from '../../utils/clear-caches-after-commit.js';
import { transaction } from '../../utils/transaction.js';
import {
	fetchIdentityByKindValue,
	fetchIdentityById,
	IDENTITIES_COLLECTION,
	EMAIL_IDENTITY_KIND,
} from './user-identities.js';
import { readReauthenticationTtl } from './reauthentication.js';
import { isEmailVouched } from './verified-email.js';

/**
 * The keys of the `auth.create` / `auth.update` hook payloads that land on the
 * identity rows, not on `directus_users`: the payloads keep their pre-identity
 * shape so the hooks extensions already register keep working.
 */
const IDENTITY_PAYLOAD_KEYS = [
	'provider',
	'external_identifier',
	'email',
	'auth_data',
];

const TOKEN_CLAIM_KEYS = [
	'access_token',
	'id_token',
	'refresh_token',
	'accessToken',
	'idToken',
	'refreshToken',
];

export type SsoProfile = {
	/** The log prefix of the protocol, `[OpenID]` */
	logPrefix: string;
	provider: string;
	identifier: string;
	email: string | undefined;
	/**
	 * The email can't create an account: unverified, and the provider requires
	 * a verified one
	 */
	emailUnverified: boolean;
	/**
	 * The provider's raw email-verified claim, absent when it sends none: the
	 * register email filter reads it as `email_verified` (81 C)
	 */
	emailVerifiedClaim?: unknown;
	userInfo: Record<string, unknown> | null;
	/**
	 * 156 A: the ID token's `auth_time`, in seconds, when the provider logged the
	 * person in; absent when it sends none (oauth2 has no ID token)
	 */
	authTime?: number;
	scope: string | null;
	/** Legacy `auth.update` payload, before its filter */
	updatePayload: Record<string, unknown>;
	/** Legacy `auth.create` payload, before its filter */
	createPayload: Record<string, unknown>;
	hookMeta: Record<string, unknown>;
	/**
	 * `AUTH_<P>_ALLOW_PUBLIC_REGISTRATION`: `false` closes registration for this
	 * provider, any other value leaves the `public_registration` setting's call
	 */
	allowPublicRegistration: unknown;
};

type SsoContext = {
	knex: Knex;
	schema: SchemaOverview;
};

/**
 * The identity a provider sent, found, linked or registered as the flow's
 * purpose asks.
 */
export async function resolveSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
	options: IdentityLookupOptions,
): Promise<UserIdentity> {
	if (options.purpose === 'register') {
		return await registerSsoAccount(context, ssoProfile);
	}

	if (options.purpose === 'link') {
		if (options.linkUserId === null) {
			throw new Error('A link names the account it adds the identity to');
		}

		return await linkSsoIdentity(context, ssoProfile, options.linkUserId);
	}

	if (options.purpose === 'reauthenticate') {
		if (options.linkUserId === null) {
			throw new Error('A reauthenticate names the account it proves');
		}

		return await reauthenticateSsoIdentity(
			context,
			ssoProfile,
			options.linkUserId,
		);
	}

	return await loginSsoIdentity(context, ssoProfile);
}

/**
 * 155 A: any identity that logs the session's account in proves its user
 * again, when the provider logged the person in within REAUTHENTICATION_TTL.
 * A provider that sends no `auth_time` is trusted with its `prompt=login`.
 *
 * @throws InvalidCredentialsError when the identity is another account's, or
 * the provider's login is older than REAUTHENTICATION_TTL
 */
export async function reauthenticateSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
	reauthenticateUserId: string,
): Promise<UserIdentity> {
	const knownIdentity = await loginSsoIdentity(context, ssoProfile);

	if (knownIdentity.user !== reauthenticateUserId) {
		useLogger().warn(
			`${ssoProfile.logPrefix} The identity is not one of the account`
			+ ` ${JSON.stringify(reauthenticateUserId)}`,
		);

		throw new InvalidCredentialsError();
	}

	if (ssoProfile.authTime === undefined) {
		// TODO(#772): untested whether Google sends auth_time for max_age=0
		useLogger().warn(
			`${ssoProfile.logPrefix} No auth_time: the fresh login is not checked`,
		);

		return knownIdentity;
	}

	if (ssoProfile.authTime * 1000 < Date.now() - readReauthenticationTtl()) {
		useLogger().warn(
			`${ssoProfile.logPrefix} The provider's login at auth_time`
			+ ` ${JSON.stringify(ssoProfile.authTime)} is older than`
			+ ' REAUTHENTICATION_TTL',
		);

		throw new InvalidCredentialsError();
	}

	return knownIdentity;
}

/**
 * Point 26 C: the login callback finds the identity, and never writes one.
 *
 * @throws InvalidCredentialsError when no account holds the identity
 */
export async function loginSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
): Promise<UserIdentity> {
	const knownIdentity = await fetchIdentityByKindValue(
		context.knex,
		ssoProfile.provider,
		ssoProfile.identifier,
	);

	if (!knownIdentity) {
		useLogger().warn(
			`${ssoProfile.logPrefix} No user holds this identity of provider`
			+ ` ${JSON.stringify(ssoProfile.provider)}`,
		);

		throw new InvalidCredentialsError();
	}

	return await updateSsoIdentity(context, ssoProfile, knownIdentity);
}

/**
 * Point 5 A: a link adds its own identity to the session's account, and only
 * it. Point 25 A: `auth.update` runs, the role aside (21 A).
 *
 * @throws UserSuspendedError when the account is not active (point 38 A)
 * @throws RecordNotUniqueError when another account holds the identity
 */
export async function linkSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
	linkUserId: string,
): Promise<UserIdentity> {
	const linkUser: { status: string } | undefined = await context.knex
		.select('status')
		.from('directus_users')
		.where('id', linkUserId)
		.first();

	// The session's access token outlives a suspension, as the link cookie does
	if (linkUser?.status !== 'active') {
		throw new UserSuspendedError();
	}

	const knownIdentity = await fetchIdentityByKindValue(
		context.knex,
		ssoProfile.provider,
		ssoProfile.identifier,
	);

	if (knownIdentity && knownIdentity.user !== linkUserId) {
		throw new RecordNotUniqueError({
			collection: IDENTITIES_COLLECTION,
			field: 'value',
			value: null,
		});
	}

	if (knownIdentity) {
		return await updateSsoIdentity(context, ssoProfile, knownIdentity);
	}

	const updatedPayload = await emitAuthUpdate(context, ssoProfile);

	const linkedIdentity = await transaction(context.knex, async (trx) => {
		const trxContext = { knex: trx, schema: context.schema };

		const identityId = await systemIdentitiesService(trxContext).createOne({
			user: linkUserId,
			kind: ssoProfile.provider,
			value: ssoProfile.identifier,
			verified: true,
			primary: false,
			email: toVouchedEmail(ssoProfile),
			auth_data: (updatedPayload['auth_data'] ?? null) as
				UserIdentity['auth_data'],
			user_info: toStoredUserInfo(ssoProfile.userInfo),
			scope: ssoProfile.scope,
		});

		await updateUserFields(trxContext, linkUserId, updatedPayload, false);

		return (await fetchIdentityById(trx, identityId as string))!;
	});

	return linkedIdentity;
}

/**
 * Point 31 B: the register callback creates the account and its first
 * identity, the provider's, and no email identity (2 A).
 *
 * @throws ForbiddenError when public registration is closed for the provider,
 * or the address fails `public_registration_email_filter`
 * @throws InvalidCredentialsError when the provider's email is unverified
 * @throws InvalidProviderError when the identity or the provider's email is
 * held by another account
 */
export async function registerSsoAccount(
	context: SsoContext,
	ssoProfile: SsoProfile,
): Promise<UserIdentity> {
	const logger = useLogger();

	const settings = await readPublicRegistrationOrRefuse(
		context,
		ssoProfile.allowPublicRegistration,
	);

	if (ssoProfile.emailUnverified) {
		logger.warn(
			`${ssoProfile.logPrefix} Unverified email can't create a user for provider`
			+ ` ${JSON.stringify(ssoProfile.provider)}`,
		);

		throw new InvalidCredentialsError();
	}

	// Point 33 A: the role mapping, then the provider's default role, then the
	// public registration role
	const createPayload = {
		...ssoProfile.createPayload,
		role: ssoProfile.createPayload['role'] ?? settings.public_registration_role,
	};

	const createdPayload: Record<string, unknown> = await emitter.emitFilter(
		'auth.create',
		createPayload,
		ssoProfile.hookMeta,
		{ database: context.knex, schema: context.schema, accountability: null },
	);

	const createdEmail = createdPayload['email'];

	const accountEmail = typeof createdEmail === 'string' && createdEmail !== ''
		? createdEmail
		: null;

	const emailFilter = settings.public_registration_email_filter;

	// Point 2 A: the filter the email register applies, on the address that
	// lands on the account; 81 C: and whether the provider proved it
	const filteredInput = {
		email: accountEmail,
		email_verified: isEmailVouched(ssoProfile.emailVerifiedClaim),
	};

	if (emailFilter && validatePayload(emailFilter, filteredInput).length !== 0) {
		throw new ForbiddenError({ reason: 'Invalid payload' });
	}

	// Never added to the account holding the email, by email match alone
	const isEmailHeld = accountEmail !== null
		&& await fetchIdentityByKindValue(
			context.knex,
			EMAIL_IDENTITY_KIND,
			accountEmail,
		);

	if (isEmailHeld) {
		logger.warn(
			`${ssoProfile.logPrefix} Failed to register user. Email held by another user`
			+ ` for provider ${JSON.stringify(ssoProfile.provider)}`,
		);

		throw new InvalidProviderError();
	}

	const identityValue = typeof createdPayload['external_identifier'] === 'string'
		? createdPayload['external_identifier']
		: ssoProfile.identifier;

	try {
		return await transaction(context.knex, async (trx) => {
			const userId = await new UsersService({ knex: trx, schema: context.schema })
				.createOne({
					...omit(createdPayload, IDENTITY_PAYLOAD_KEYS),
					identities: [{
						kind: ssoProfile.provider,
						value: identityValue,
						verified: true,
						primary: true,
						email: accountEmail,
						auth_data: (createdPayload['auth_data'] ?? null) as
							UserIdentity['auth_data'],
						user_info: toStoredUserInfo(ssoProfile.userInfo),
						scope: ssoProfile.scope,
					}],
				});

			const createdIdentity = await fetchIdentityByKindValue(
				trx,
				ssoProfile.provider,
				identityValue,
			);

			if (!createdIdentity) {
				throw new Error(
					`The user ${JSON.stringify(userId)} was created without its identity`,
				);
			}

			return createdIdentity;
		});
	}
	catch (error) {
		if (isDirectusError(error, ErrorCode.RecordNotUnique)) {
			logger.warn(
				error,
				`${ssoProfile.logPrefix} Failed to register user. User not unique`,
			);

			throw new InvalidProviderError();
		}

		throw error;
	}
}

/**
 * The claims of `userInfo`, never a token at any depth: those stay in the hidden
 * `auth_data`.
 */
export function toStoredUserInfo(
	userInfo: Record<string, unknown> | null,
): Record<string, unknown> | null {
	if (userInfo === null) {
		return null;
	}

	return withoutTokenClaims(userInfo) as Record<string, unknown>;
}

function withoutTokenClaims(claimValue: unknown): unknown {
	if (Array.isArray(claimValue)) {
		return claimValue.map(withoutTokenClaims);
	}

	if (claimValue === null || typeof claimValue !== 'object') {
		return claimValue;
	}

	return Object.fromEntries(
		Object.entries(omit(claimValue, TOKEN_CLAIM_KEYS))
			.map(([claimKey, nestedValue]) => {
				return [claimKey, withoutTokenClaims(nestedValue)];
			}),
	);
}

async function updateSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
	knownIdentity: UserIdentity,
): Promise<UserIdentity> {
	const updatedPayload = await emitAuthUpdate(context, ssoProfile);

	// Point 21 A: the provider that created the account holds its oldest
	// identity, and only it rewrites the role
	const isAccountCreatorIdentity = await isOldestIdentity(context, knownIdentity);

	await updateUserFields(
		context,
		knownIdentity.user,
		updatedPayload,
		isAccountCreatorIdentity,
	);

	// Point 14 A: the address the provider sent is kept on its row, never a login
	const identityFields: Partial<UserIdentity> = {
		email: toVouchedEmail(ssoProfile),
		user_info: toStoredUserInfo(ssoProfile.userInfo),
		scope: ssoProfile.scope,
	};

	if (updatedPayload['auth_data'] !== undefined) {
		identityFields.auth_data = updatedPayload['auth_data'] as
			UserIdentity['auth_data'];
	}

	await systemIdentitiesService(context).updateOne(knownIdentity.id, identityFields);

	// Point 3 A: only a changed address can change what a filter context read;
	// a login rewrites its tokens every time
	if (knownIdentity.email !== identityFields.email) {
		await flushResponseCacheAfterCommit(context.knex, getCache().cache);
	}

	return (await fetchIdentityById(context.knex, knownIdentity.id))!;
}

/**
 * 93 B': the address a link or a login stores on its row. One the provider
 * does not vouch for is dropped while REQUIRE_VERIFIED_EMAIL is on, so a
 * `$CURRENT_USER.identities.email` filter never matches an unproven claim.
 */
function toVouchedEmail(ssoProfile: SsoProfile): string | null {
	if (ssoProfile.emailUnverified) {
		return null;
	}

	return ssoProfile.email ?? null;
}

async function emitAuthUpdate(
	context: SsoContext,
	ssoProfile: SsoProfile,
): Promise<Record<string, unknown>> {
	return await emitter.emitFilter(
		'auth.update',
		ssoProfile.updatePayload,
		ssoProfile.hookMeta,
		{ database: context.knex, schema: context.schema, accountability: null },
	);
}

async function updateUserFields(
	context: SsoContext,
	userId: string,
	updatedPayload: Record<string, unknown>,
	isAccountCreatorIdentity: boolean,
): Promise<void> {
	const omittedKeys = isAccountCreatorIdentity
		? IDENTITY_PAYLOAD_KEYS
		: [...IDENTITY_PAYLOAD_KEYS, 'role'];

	const userFields = omit(updatedPayload, omittedKeys);

	if (Object.values(userFields).some((fieldValue) => fieldValue !== undefined)) {
		await new UsersService({ knex: context.knex, schema: context.schema })
			.updateOne(userId, userFields);
	}
}

async function isOldestIdentity(
	context: SsoContext,
	knownIdentity: UserIdentity,
): Promise<boolean> {
	const oldestIdentity: { id: string } | undefined = await context.knex
		.select('id')
		.from(IDENTITIES_COLLECTION)
		.where('user', knownIdentity.user)
		.orderBy([
			{ column: 'date_created', order: 'asc' },
			{ column: 'id', order: 'asc' },
		])
		.first();

	return oldestIdentity?.id === knownIdentity.id;
}

/**
 * The refresh token a provider rotated on a session refresh.
 */
export async function updateIdentityAuthData(
	context: SsoContext,
	identityId: string,
	authData: string,
): Promise<void> {
	await systemIdentitiesService(context)
		.updateOne(identityId, { auth_data: authData });
}

/**
 * Null accountability: the sync writes no activity and no revision, and
 * `auth_data` stays out of `directus_revisions`.
 */
function systemIdentitiesService(context: SsoContext): UserIdentitiesService {
	return new UserIdentitiesService({
		knex: context.knex,
		schema: context.schema,
		accountability: null,
	});
}
