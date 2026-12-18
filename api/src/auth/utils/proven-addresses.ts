import type { SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import { useLogger } from '../../logger/index.js';
import { recordAuthEvents } from '../../services/auth-events.js';
import { ItemsService } from '../../services/items.js';
import { MailService } from '../../services/mail/index.js';
import {
	readSavedMailLanguage,
	readTemplateLanguage,
} from '../../services/mail/language.js';
import { NotificationsService } from '../../services/notifications.js';
import { systemEmailsService } from '../../services/user-emails.js';
import { systemIdentitiesService } from '../../services/user-identities.js';
import { toUserPageUrl } from '../../utils/user-page-url.js';
import { AddressOnOtherAccountError } from './address-errors.js';
import {
	listAccountProviders,
	signAddressProof,
	type AddressProof,
} from './address-tokens.js';
import { toProviderLabel } from './provider-labels.js';
import {
	EMAILS_COLLECTION,
	fetchEmailByAddress,
	selectAddressProofs,
	type StoredUserEmail,
} from './user-emails.js';
import {
	fetchIdentityByKindValue,
	MAIL_LINK_IDENTITY_KIND,
} from './user-identities.js';

type AddressContext = {
	knex: Knex;
	schema: SchemaOverview;
};

/**
 * An address its provider or its mailbox proved, added to the account. A
 * mailed link writes the mail-link identity proving it, once (180.1 A); an
 * SSO proof leaves its identity, pointing at the address, to the caller.
 * Returns the id of the address row.
 *
 * @throws AddressOnOtherAccountError when another account holds it
 */
export async function writeProvenAddress(
	context: AddressContext,
	userId: string,
	address: string,
	proofIdentityKind: string,
): Promise<string> {
	const addressRow = await fetchEmailByAddress(context.knex, address);

	if (addressRow !== undefined && addressRow.user !== userId) {
		throw await createHeldAddressError(context, addressRow);
	}

	const addressId = addressRow?.id ?? await systemEmailsService(context)
		.createOne({ user: userId, address }) as string;

	if (proofIdentityKind !== MAIL_LINK_IDENTITY_KIND) {
		return addressId;
	}

	const mailLinkValue = address.toLowerCase();

	// 180.1 A: a second click at once reads the identity the first one wrote.
	// TODO(#610): SQLite ignores FOR UPDATE, the second click then fails
	if (addressRow !== undefined) {
		await context.knex
			.select('id')
			.from(EMAILS_COLLECTION)
			.where('id', addressId)
			.forUpdate();
	}

	const knownMailLinkIdentity = addressRow === undefined
		? undefined
		: await fetchIdentityByKindValue(context.knex, proofIdentityKind, mailLinkValue);

	// A proof of another row is refused by the unique (kind, value)
	if (knownMailLinkIdentity?.email !== addressId) {
		await systemIdentitiesService(context).createOne({
			user: userId,
			kind: MAIL_LINK_IDENTITY_KIND,
			value: mailLinkValue,
			email: addressId,
		});
	}

	return addressId;
}

/** 180.1 A: another account proved the address first, nothing to offer */
export async function createHeldAddressError(
	context: AddressContext,
	addressRow: StoredUserEmail,
): Promise<Error> {
	return new AddressOnOtherAccountError({
		address: addressRow.address,
		providers: await listAccountProviders(context.knex, addressRow.user),
	});
}

/**
 * 173.1 A: someone proved an address another account holds unverified. Logs
 * the claim, then offers to log in to that account, or to take the address.
 */
export async function recordClaimAndCreateHeldAddressError(
	context: AddressContext,
	addressRow: StoredUserEmail,
	proofOptions: Omit<AddressProof, 'address' | 'providers'>,
): Promise<Error> {
	const { address } = addressRow;

	const providers = await listAccountProviders(context.knex, addressRow.user);

	await recordAuthEvents(context, [{
		event: 'address_claim',
		address,
		from_user: addressRow.user,
	}]);

	return new AddressOnOtherAccountError({
		address,
		providers,
		canRegister: proofOptions.canRegister,
		proof: signAddressProof(
			{ address, providers, ...proofOptions },
			'5m',
		),
		...proofOptions.identity !== undefined && {
			provider: proofOptions.identity.kind,
		},
	});
}

/**
 * Takes an unverified address off its account, for the one that proved it:
 * the account is told, its next address turns primary (175 A: it may keep
 * none). The proving account's row is the caller's to write.
 */
export async function releaseAddress(
	trxContext: AddressContext,
	addressRow: StoredUserEmail,
): Promise<void> {
	// e: the proof of the address leaves with it; an SSO identity stays a login
	await systemIdentitiesService(trxContext).deleteByQuery({
		filter: {
			email: { _eq: addressRow.id },
			kind: { _eq: MAIL_LINK_IDENTITY_KIND },
		},
	});

	// Past UserEmailsService, which keeps an account's last and primary address
	await new ItemsService(EMAILS_COLLECTION, {
		knex: trxContext.knex,
		schema: trxContext.schema,
		accountability: null,
	}).deleteOne(addressRow.id);

	if (addressRow.primary) {
		const nextRow: { id: string } | undefined = await trxContext.knex
			.select('id')
			.from(EMAILS_COLLECTION)
			.where('user', addressRow.user)
			.orderByRaw('EXISTS ? desc', [selectAddressProofs(trxContext.knex)])
			.orderBy([
				{ column: 'date_created', order: 'asc' },
				{ column: 'id', order: 'asc' },
			])
			.first();

		if (nextRow !== undefined) {
			await systemEmailsService(trxContext)
				.updateOne(nextRow.id, { primary: true });
		}
	}

	await new NotificationsService({
		knex: trxContext.knex,
		schema: trxContext.schema,
		accountability: null,
	}).createOne({
		recipient: addressRow.user,
		subject: `${addressRow.address} left your account`,
		message: `The owner of ${addressRow.address} proved it is theirs: it moved`
			+ ' to their account. Yours keeps everything else.',
	});
}

/**
 * The identity an address proof carries joins the account, pointing at the
 * address it proved. One the account holds already only points at it.
 */
export async function joinProofIdentity(
	trxContext: AddressContext,
	userId: string,
	proofIdentity: NonNullable<AddressProof['identity']>,
	addressId: string,
): Promise<void> {
	const { kind, value } = proofIdentity;

	const knownIdentity = await fetchIdentityByKindValue(
		trxContext.knex,
		kind,
		value,
	);

	if (knownIdentity?.user === userId) {
		await systemIdentitiesService(trxContext)
			.updateOne(knownIdentity.id, { email: addressId });

		return;
	}

	// Another account's identity is refused by the unique (kind, value)
	await systemIdentitiesService(trxContext)
		.createOne({ user: userId, kind, value, email: addressId });
}

/**
 * 173.2.1 A: an identity joined the account by its address alone. Told to the
 * account's other verified addresses.
 */
export async function mailLinkedIdentity(
	context: AddressContext,
	userId: string,
	linkedIdentity: { provider: string; address: string },
): Promise<void> {
	const otherRows: { address: string }[] = await context.knex
		.select('address')
		.from(EMAILS_COLLECTION)
		.where('user', userId)
		.whereExists(selectAddressProofs(context.knex))
		.whereRaw('LOWER(??) <> LOWER(?)', ['address', linkedIdentity.address]);

	if (otherRows.length === 0) {
		return;
	}

	const providerLabel = toProviderLabel(linkedIdentity.provider);

	const mailLanguage = await readTemplateLanguage(
		'identity-linked',
		await readSavedMailLanguage(context.knex, userId),
	);

	new MailService({ ...context, accountability: null })
		.send({
			to: otherRows.map(({ address }) => address),
			subject: {
				en: `${providerLabel} now logs in to your account`,
				fr: `Votre compte s'ouvre désormais avec ${providerLabel}`,
			}[mailLanguage],
			template: {
				name: 'identity-linked',
				language: mailLanguage,
				data: {
					url: toUserPageUrl('USER_ACCOUNT_URL', ['admin', 'users', userId])
						.toString(),
					provider: providerLabel,
					email: linkedIdentity.address,
				},
			},
		})
		.catch((error) => {
			useLogger().error(error, 'Could not send the linked identity mail');
		});
}
