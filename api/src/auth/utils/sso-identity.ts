import {
	ErrorCode,
	ForbiddenError,
	InvalidCredentialsError,
	InvalidProviderError,
	isDirectusError,
	ReauthenticationRequiredError,
	RecordNotUniqueError,
	UserSuspendedError,
} from '@directus/errors';
import type {
	MutationOptions,
	SchemaOverview,
} from '@directus/types';
import { validatePayload } from '@directus/utils';
import type { Knex } from 'knex';
import emitter from '../../emitter.js';
import { useLogger } from '../../logger/index.js';
import { recordAuthEvents } from '../../services/auth-events.js';
import { SettingsService } from '../../services/settings.js';
import { systemIdentitiesService } from '../../services/user-identities.js';
import {
	activateRegisteredUser,
	type PublicRegistrationSettings,
	readPublicRegistrationOrRefuse,
	removeSquattedAccess,
	UsersService,
} from '../../services/users.js';
import type {
	IdentityLookupOptions,
	SsoProfile,
	UserIdentity,
} from '../../types/index.js';
import { omit } from '../../utils/lodash-es-used.js';
import {
	type EmittingHandler,
	transactionEmittingActions,
} from '../../utils/transaction-emitting-actions.js';
import {
	fetchIdentityByKindValue,
	fetchIdentityById,
	IDENTITIES_COLLECTION,
} from './stored-user-identities.js';
import {
	AddressNotProvidedError,
	AddressNotVouchedError,
} from './address-errors.js';
import {
	recordClaimAndCreateHeldAddressError,
	createHeldAddressError,
	flagRenamedAddressContact,
	mailLinkedIdentity,
	writeProvenAddress,
} from '../../services/proven-addresses.js';
import { listAccountProviders } from './account-logins.js';
import { listPasswordProviderNames } from './provider-labels.js';
import { readReauthenticationTtl } from './reauthentication.js';
import {
	fetchEmailByAddress,
	isAddressProven,
	type StoredUserEmail,
} from './stored-user-emails.js';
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

type SsoContext = {
	knex: Knex;
	schema: SchemaOverview;
	ip?: string | null;
	/** 305 A: holds the action hooks until the transaction of `knex` commits */
	bypassEmitAction?: MutationOptions['bypassEmitAction'];
};

/** 302 B: who the auth events of a login name, no user before it found one */
function toEventContext(context: SsoContext, userId: string | null) {
	return {
		knex: context.knex,
		schema: context.schema,
		requester: { user: userId, ip: context.ip ?? null },
		bypassEmitAction: context.bypassEmitAction,
	};
}

/**
 * The identity a provider sent, found, linked or registered as the flow's
 * purpose asks.
 */
export async function resolveSsoIdentity(
	protocolContext: SsoContext,
	ssoProfile: SsoProfile,
	options: IdentityLookupOptions,
): Promise<UserIdentity> {
	const context = { ...protocolContext, ip: options.ip ?? null };

	if (options.purpose === 'register') {
		return await registerSsoAccount(context, ssoProfile);
	}

	if (options.purpose === 'link') {
		if (options.accountUserId === null) { // bb-unit-only: it starts from a logged in account
			throw new Error('A link names the account it adds the identity to');
		}

		return await linkSsoIdentity(context, ssoProfile, options.accountUserId);
	}

	if (options.purpose === 'reauthenticate') {
		if (options.accountUserId === null) { // bb-unit-only: it starts from a logged in account
			throw new Error('A reauthenticate names the account it proves');
		}

		return await reauthenticateSsoIdentity(
			context,
			ssoProfile,
			options.accountUserId,
		);
	}

	return await loginSsoIdentity(context, ssoProfile);
}

/**
 * 155 A: any identity that logs the session's account in proves its user
 * again, when the provider logged the person in within REAUTHENTICATION_TTL.
 * 4 A: a provider that sends no `auth_time` proves nothing, whatever its
 * `prompt=login`: an OAuth2 one never does, Google ignores it.
 *
 * @throws InvalidCredentialsError when the identity is another account's, or
 * the provider's login is older than REAUTHENTICATION_TTL
 * @throws ReauthenticationRequiredError when the provider sends no `auth_time`
 */
export async function reauthenticateSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
	reauthenticateUserId: string,
): Promise<UserIdentity> {
	// Never joined to an account by its address: the proof is one it holds
	const storedIdentity = await fetchSsoIdentity(context, ssoProfile);

	if (storedIdentity?.user !== reauthenticateUserId) {
		useLogger().warn(
			`${ssoProfile.logPrefix} The identity is not one of the account`
			+ ` ${JSON.stringify(reauthenticateUserId)}`,
		);

		throw new InvalidCredentialsError();
	}

	const knownIdentity = await loginSsoIdentity(context, ssoProfile);

	if (ssoProfile.authTime === undefined) {
		throw new ReauthenticationRequiredError();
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
 * 177.2 A, 181 A: the address a login proves, the one its provider verified.
 * An unverified address counts as none, and none is refused while the
 * provider's REQUIRE_VERIFIED_EMAIL is on, its default.
 *
 * @throws AddressNotProvidedError when the provider sends no address
 * @throws AddressNotVouchedError when it sends one it did not verify
 */
async function readProvenAddress(
	context: SsoContext,
	ssoProfile: SsoProfile,
): Promise<string | null> {
	const { provider, email } = ssoProfile;

	if (email && isEmailVouched(ssoProfile.emailVerifiedClaim)) {
		return email;
	}

	if (!ssoProfile.requireVerifiedEmail) {
		return null;
	}

	if (!email) {
		useLogger().warn(
			`${ssoProfile.logPrefix} Provider ${JSON.stringify(provider)} sent no`
			+ ` email for the scope ${JSON.stringify(ssoProfile.scope)}`,
		);

		throw new AddressNotProvidedError({ provider });
	}

	const settings = await new SettingsService(context)
		.readSingleton({ fields: ['public_registration'] });

	throw new AddressNotVouchedError({
		provider,
		address: email,
		publicRegistration: Boolean(settings['public_registration']),
	});
}

/**
 * Point 26 C: the login callback finds the identity. 173.2.1 A: one no account
 * holds joins the account holding its address.
 *
 * @throws InvalidCredentialsError when no account holds the identity nor its
 * address
 * @throws AddressOnOtherAccountError when the account holds it unverified
 */
export async function loginSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
): Promise<UserIdentity> {
	const provenAddress = await readProvenAddress(context, ssoProfile);

	const knownIdentity = await fetchSsoIdentity(context, ssoProfile);

	if (knownIdentity) {
		return await updateSsoIdentity(
			context,
			ssoProfile,
			knownIdentity,
			provenAddress,
		);
	}

	const joinedIdentity = await joinAccountByAddress(
		context,
		ssoProfile,
		provenAddress,
	);

	if (joinedIdentity) {
		return joinedIdentity;
	}

	useLogger().warn(
		`${ssoProfile.logPrefix} No user holds this identity of provider`
		+ ` ${JSON.stringify(ssoProfile.provider)}`,
	);

	throw new InvalidCredentialsError();
}

/**
 * Point 5 A: a link adds its identity to the session's account, with the
 * address it proves (168 A). Point 25 A: `auth.update` runs, the role aside
 * (21 A).
 *
 * @throws UserSuspendedError when the account is not active (point 38 A)
 * @throws RecordNotUniqueError when another account holds the identity
 * @throws AddressOnOtherAccountError when another account holds the address
 */
export async function linkSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
	accountUserId: string,
): Promise<UserIdentity> {
	// The session's access token outlives a suspension, as the link cookie does
	await refuseInactiveUser(context, accountUserId);

	const provenAddress = await readProvenAddress(context, ssoProfile);

	const knownIdentity = await fetchSsoIdentity(context, ssoProfile);

	if (knownIdentity && knownIdentity.user !== accountUserId) {
		throw new RecordNotUniqueError({
			collection: IDENTITIES_COLLECTION,
			field: 'value',
			value: null,
		});
	}

	const addressRow = provenAddress === null
		? undefined
		: await fetchEmailByAddress(context.knex, provenAddress);

	if (addressRow && addressRow.user !== accountUserId) {
		if (await isAddressProven(context.knex, addressRow.id)) {
			throw await createHeldAddressError(context, addressRow);
		}

		throw await recordClaimAndCreateHeldAddressError(
			toEventContext(context, accountUserId),
			addressRow,
			{
				takeBackTo: accountUserId,
				canRegister: false,
				identity: { kind: ssoProfile.provider, value: ssoProfile.identifier },
			},
		);
	}

	if (knownIdentity) {
		return await updateSsoIdentity(
			context,
			ssoProfile,
			knownIdentity,
			provenAddress,
		);
	}

	const linkedIdentity = await transactionEmittingActions(
		context.knex,
		async (trx, bypassEmitAction) => {
			const trxContext = {
				...context,
				knex: trx,
				bypassEmitAction,
			};

			const createdIdentity = await createAccountIdentity(
				trxContext,
				ssoProfile,
				accountUserId,
				provenAddress,
			);

			await recordAuthEvents(toEventContext(trxContext, accountUserId), [{
				event: 'identity_link',
				address: provenAddress,
				to_user: accountUserId,
			}]);

			return createdIdentity;
		},
	);

	return linkedIdentity;
}

/**
 * Point 31 B: the register callback creates the account, its first identity,
 * the provider's, and the address it proved. 173.2.1 A: an address another
 * account holds logs in to that account.
 *
 * @throws ForbiddenError when public registration is closed for the provider,
 * or the address fails `public_registration_email_filter`
 * @throws AddressOnOtherAccountError when an account holds the address
 * unverified
 * @throws InvalidProviderError when another account holds the identity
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

	const provenAddress = await readProvenAddress(context, ssoProfile);

	if (await fetchSsoIdentity(context, ssoProfile)) {
		logger.warn(
			`${ssoProfile.logPrefix} Failed to register user. User not unique`,
		);

		throw new InvalidProviderError();
	}

	const joinedIdentity = await joinAccountByAddress(
		context,
		ssoProfile,
		provenAddress,
	);

	if (joinedIdentity) {
		return joinedIdentity;
	}

	const createdPayload = await buildRegisteredAccount(
		context,
		ssoProfile,
		settings,
		provenAddress,
	);

	const createdEmail = createdPayload['email'];

	// The hook's address is trusted as the provider's verified one is
	const accountAddress = typeof createdEmail === 'string' && createdEmail !== ''
		? createdEmail
		: null;

	const identityValue = typeof createdPayload['external_identifier'] === 'string'
		? createdPayload['external_identifier']
		: ssoProfile.identifier;

	try {
		const createAccount: EmittingHandler<UserIdentity> = async (
			trx,
			bypassEmitAction,
		) => {
			const trxContext = { ...context, knex: trx, bypassEmitAction };

			const userId = await new UsersService(trxContext).createOne({
				...omit(createdPayload, IDENTITY_PAYLOAD_KEYS),
				...accountAddress !== null && {
					emails: [{ address: accountAddress, contact: true }],
				},
				identities: [{
					kind: ssoProfile.provider,
					value: identityValue,
					auth_data: (createdPayload['auth_data'] ?? null) as
						UserIdentity['auth_data'],
					user_info: toStoredUserInfo(ssoProfile.userInfo),
					scope: ssoProfile.scope,
				}],
			}, { bypassEmitAction }) as string;

			const createdIdentity = await fetchIdentityByKindValue(
				trx,
				ssoProfile.provider,
				identityValue,
			);

			if (!createdIdentity) { // bb-unit-only: its own transaction just wrote it
				throw new Error(
					`The user ${JSON.stringify(userId)} was created without its identity`,
				);
			}

			if (accountAddress === null) {
				return createdIdentity;
			}

			await systemIdentitiesService(trxContext).updateOne(createdIdentity.id, {
				email: await writeProvenAddress(
					toEventContext(trxContext, userId),
					userId,
					accountAddress,
					ssoProfile.provider,
				),
			}, { bypassEmitAction });

			await recordAuthEvents(toEventContext(trxContext, userId), [{
				event: 'address_register',
				address: accountAddress,
				to_user: userId,
			}]);

			return (await fetchIdentityById(trx, createdIdentity.id))!;
		};

		const registeredIdentity = await transactionEmittingActions(
			context.knex,
			createAccount,
		);

		return registeredIdentity;
	}
	catch (error) {
		if (isDirectusError(error, ErrorCode.RecordNotUnique)) { // bb-unit-only: two registers at once
			logger.warn(
				error,
				`${ssoProfile.logPrefix} Failed to register user. User not unique`,
			);

			throw new InvalidProviderError();
		}

		throw error; // bb-unit-only: a database failure
	}
}

/**
 * The fields of a new account, as the `auth.create` hook leaves them.
 *
 * @throws ForbiddenError when its address fails
 * `public_registration_email_filter`
 */
async function buildRegisteredAccount(
	context: SsoContext,
	ssoProfile: SsoProfile,
	settings: PublicRegistrationSettings,
	provenAddress: string | null,
): Promise<Record<string, unknown>> {
	// Point 33 A: the role mapping, then the provider's default role, then the
	// public registration role
	const createPayload = {
		...ssoProfile.createPayload,
		email: provenAddress ?? undefined,
		role: ssoProfile.createPayload['role'] ?? settings.public_registration_role,
	};

	const createdPayload: Record<string, unknown> = await emitter.emitFilter(
		'auth.create',
		createPayload,
		ssoProfile.hookMeta,
		{ database: context.knex, schema: context.schema, accountability: null },
	);

	const emailFilter = settings.public_registration_email_filter;

	// Point 2 A: the filter the email register applies, on the address that
	// lands on the account; 81 C: and whether the provider proved it
	const filteredInput = {
		email: createdPayload['email'] || null,
		email_verified: Boolean(createdPayload['email']),
	};

	if (emailFilter && validatePayload(emailFilter, filteredInput).length !== 0) {
		throw new ForbiddenError({ reason: 'Invalid payload' });
	}

	return createdPayload;
}

/**
 * 173.2.1 A: the identity joins the account holding its proven address, when
 * that account proved it too. 469 A: or when it is the account's contact
 * address, as a reset would. Undefined when no account holds it.
 *
 * @throws UserSuspendedError when that account is not active, nor unverified
 * on its contact address
 * @throws AddressOnOtherAccountError when it holds the address unverified, not
 * as its contact address, or behind a TFA or another login
 */
async function joinAccountByAddress(
	context: SsoContext,
	ssoProfile: SsoProfile,
	provenAddress: string | null,
): Promise<UserIdentity | undefined> {
	const addressRow = provenAddress === null
		? undefined
		: await fetchEmailByAddress(context.knex, provenAddress);

	if (provenAddress === null || addressRow === undefined) {
		return undefined;
	}

	const addressProven = await isAddressProven(context.knex, addressRow.id);

	const resetByVouch = !addressProven
		&& await isResettableByVouch(context, addressRow);

	if (!addressProven && !resetByVouch) {
		const offeredAccount = await readOfferedAccount(
			context,
			ssoProfile,
			provenAddress,
		);

		throw await recordClaimAndCreateHeldAddressError(
			toEventContext(context, null),
			addressRow,
			{
				canRegister: offeredAccount !== null,
				identity: {
					kind: ssoProfile.provider,
					value: ssoProfile.identifier,
					...offeredAccount !== null && { account: offeredAccount },
				},
			},
		);
	}

	await refuseInactiveUser(
		context,
		addressRow.user,
		resetByVouch
			? ['active', 'unverified']
			: ['active'],
	);

	const joinedIdentity = await transactionEmittingActions(
		context.knex,
		async (trx, bypassEmitAction) => {
			const trxContext = {
				...context,
				knex: trx,
				bypassEmitAction,
			};

			// 469 A: what a reset does, the provider's word standing for the mail
			if (resetByVouch) {
				await resetVouchedAccount(trxContext, addressRow);
			}

			const createdIdentity = await createAccountIdentity(
				trxContext,
				ssoProfile,
				addressRow.user,
				provenAddress,
			);

			await recordAuthEvents(toEventContext(trxContext, addressRow.user), [{
				event: 'identity_link',
				address: provenAddress,
				to_user: addressRow.user,
			}]);

			return createdIdentity;
		},
	);

	await mailLinkedIdentity(context, addressRow.user, {
		provider: ssoProfile.provider,
		address: provenAddress,
	});

	return joinedIdentity;
}

/**
 * The fields of the new account an address proof offers, null when public
 * registration refuses it. No token: the browser can read them.
 */
async function readOfferedAccount(
	context: SsoContext,
	ssoProfile: SsoProfile,
	provenAddress: string,
): Promise<Record<string, unknown> | null> {
	try {
		const settings = await readPublicRegistrationOrRefuse(
			context,
			ssoProfile.allowPublicRegistration,
		);

		return omit(
			await buildRegisteredAccount(context, ssoProfile, settings, provenAddress),
			IDENTITY_PAYLOAD_KEYS,
		);
	}
	catch (error) {
		if (isDirectusError(error, ErrorCode.Forbidden)) { // bb-unit-only: a database failure
			return null;
		}

		throw error; // bb-unit-only: a database failure
	}
}

async function refuseInactiveUser(
	context: SsoContext,
	userId: string,
	allowedStatuses: string[] = ['active'],
): Promise<void> {
	const userRow: { status: string } | undefined = await context.knex
		.select('status')
		.from('directus_users')
		.where('id', userId)
		.first();

	if (userRow === undefined || !allowedStatuses.includes(userRow.status)) {
		throw new UserSuspendedError();
	}
}

/**
 * 469 A: the reset mail goes to the contact address, verified or not, so a
 * provider vouching for it proves the inbox that mail would reach. Not past
 * an OTP, nor past another login the reset lets go first (173.3 A).
 */
async function isResettableByVouch(
	context: SsoContext,
	addressRow: StoredUserEmail,
): Promise<boolean> {
	if (!addressRow.contact) {
		return false;
	}

	const accountRow: { tfa_secret: string | null } | undefined = await context
		.knex
		.select('tfa_secret')
		.from('directus_users')
		.where('id', addressRow.user)
		.first();

	if (accountRow === undefined || accountRow.tfa_secret !== null) {
		return false;
	}

	const passwordProviderNames = listPasswordProviderNames();

	const accountProviderNames = await listAccountProviders(
		context.knex,
		addressRow.user,
	);

	return accountProviderNames.every((providerName) => {
		return passwordProviderNames.includes(providerName);
	});
}

/**
 * 469 A, 325 A: whoever registered the address unproven keeps no way in. The
 * password goes, and with it every session; the account turns active.
 */
async function resetVouchedAccount(
	trxContext: SsoContext & {
		bypassEmitAction: MutationOptions['bypassEmitAction'];
	},
	addressRow: StoredUserEmail,
): Promise<void> {
	const { bypassEmitAction } = trxContext;

	await new UsersService(trxContext).updateOne(
		addressRow.user,
		{ password: null },
		{ bypassEmitAction },
	);

	await activateRegisteredUser(trxContext, addressRow.user);

	await removeSquattedAccess(
		toEventContext(trxContext, addressRow.user),
		null,
		{ id: addressRow.user, email: addressRow.address },
	);
}

async function fetchSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
): Promise<UserIdentity | undefined> {
	return await fetchIdentityByKindValue(
		context.knex,
		ssoProfile.provider,
		ssoProfile.identifier,
	);
}

/** Adds the profile's identity to an account that exists already */
async function createAccountIdentity(
	trxContext: SsoContext,
	ssoProfile: SsoProfile,
	userId: string,
	provenAddress: string | null,
): Promise<UserIdentity> {
	const { bypassEmitAction } = trxContext;
	const updatedPayload = await emitAuthUpdate(trxContext, ssoProfile);

	const identityId = await systemIdentitiesService(trxContext).createOne({
		user: userId,
		kind: ssoProfile.provider,
		value: ssoProfile.identifier,
		email: provenAddress === null
			? null
			: await writeProvenAddress(
				toEventContext(trxContext, userId),
				userId,
				provenAddress,
				ssoProfile.provider,
			),
		auth_data: (updatedPayload['auth_data'] ?? null) as
			UserIdentity['auth_data'],
		user_info: toStoredUserInfo(ssoProfile.userInfo),
		scope: ssoProfile.scope,
	}, { bypassEmitAction });

	await updateUserFields(trxContext, userId, updatedPayload);

	return (await fetchIdentityById(trxContext.knex, identityId as string))!;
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
		Object.entries(claimValue)
			.filter(([claimKey]) => {
				// The protocols flatten their profile: `session.access_token`
				return !TOKEN_CLAIM_KEYS.includes(claimKey.split('.').at(-1)!);
			})
			.map(([claimKey, nestedValue]) => {
				return [claimKey, withoutTokenClaims(nestedValue)];
			}),
	);
}

async function updateSsoIdentity(
	context: SsoContext,
	ssoProfile: SsoProfile,
	knownIdentity: UserIdentity,
	provenAddress: string | null,
): Promise<UserIdentity> {
	const updatedPayload = await emitAuthUpdate(context, ssoProfile);

	await transactionEmittingActions(
		context.knex,
		async (trx, bypassEmitAction) => {
			await writeKnownIdentity(
				{ ...context, knex: trx, bypassEmitAction },
				ssoProfile,
				knownIdentity,
				provenAddress,
				updatedPayload,
			);
		},
	);

	return (await fetchIdentityById(context.knex, knownIdentity.id))!;
}

async function writeKnownIdentity(
	trxContext: SsoContext,
	ssoProfile: SsoProfile,
	knownIdentity: UserIdentity,
	provenAddress: string | null,
	updatedPayload: Record<string, unknown>,
): Promise<void> {
	const { bypassEmitAction } = trxContext;

	await updateUserFields(trxContext, knownIdentity.user, updatedPayload);

	const identityFields: Partial<UserIdentity> = {
		user_info: toStoredUserInfo(ssoProfile.userInfo),
		scope: ssoProfile.scope,
	};

	if (updatedPayload['auth_data'] !== undefined) {
		identityFields.auth_data = updatedPayload['auth_data'] as
			UserIdentity['auth_data'];
	}

	const addressId = provenAddress === null
		? null
		: await writeLoginAddress(
			trxContext,
			ssoProfile,
			knownIdentity.user,
			provenAddress,
		);

	// Rule 15 B: an unchanged address leaves the response cache alone
	if (addressId !== null && addressId !== knownIdentity.email) {
		identityFields.email = addressId;
	}

	await systemIdentitiesService(trxContext)
		.updateOne(knownIdentity.id, identityFields, { bypassEmitAction });

	if (identityFields.email !== undefined
		&& typeof knownIdentity.email === 'string') {
		await flagRenamedAddressContact(
			trxContext,
			knownIdentity.email,
			addressId!,
		);
	}
}

/**
 * The address a known identity proves lands on its account, or stays on the
 * one holding it: the identity logs in either way, null then.
 */
async function writeLoginAddress(
	context: SsoContext,
	ssoProfile: SsoProfile,
	userId: string,
	provenAddress: string,
): Promise<string | null> {
	const addressRow = await fetchEmailByAddress(context.knex, provenAddress);

	if (addressRow && addressRow.user !== userId) {
		useLogger().warn(
			`${ssoProfile.logPrefix} The address of a login of the account`
			+ ` ${JSON.stringify(userId)} is on the account`
			+ ` ${JSON.stringify(addressRow.user)}: left there`,
		);

		return null;
	}

	return await writeProvenAddress(
		toEventContext(context, userId),
		userId,
		provenAddress,
		ssoProfile.provider,
	);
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

/**
 * 2: a provider maps the role at the register only, a login or a link never
 * rewrites it. This may change with PR #749 (multi-role users).
 */
async function updateUserFields(
	context: SsoContext,
	userId: string,
	updatedPayload: Record<string, unknown>,
): Promise<void> {
	const userFields = omit(updatedPayload, [...IDENTITY_PAYLOAD_KEYS, 'role']);

	if (Object.values(userFields).some((fieldValue) => fieldValue !== undefined)) {
		await new UsersService({ knex: context.knex, schema: context.schema })
			.updateOne(
				userId,
				userFields,
				{ bypassEmitAction: context.bypassEmitAction },
			);
	}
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
