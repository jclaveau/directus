import { InvalidPayloadError } from '@directus/errors';
import type { MutationOptions, SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import { useLogger } from '../logger/index.js';
import {
	type AuthEventRequester,
	recordAuthEvents,
} from './auth-events.js';
import { ItemsService } from './items.js';
import { MailService } from './mail/index.js';
import {
	type MailLanguage,
	readNotificationLanguage,
	readSavedMailLanguage,
	translateTemplateMail,
} from './mail/language.js';
import {
	type NotificationText,
	translateTemplateNotification,
} from './mail/notification-templates.js';
import { NotificationsService } from './notifications.js';
import { holdsSecondFactor } from './tfa.js';
import { systemEmailsService } from './user-emails.js';
import { systemIdentitiesService } from './user-identities.js';
import { toUserPageUrl } from '../utils/user-page-url.js';
import { listAccountProviders } from '../auth/utils/account-logins.js';
import { AddressOnOtherAccountError } from '../auth/utils/address-errors.js';
import {
	signAddressProof,
	type AddressProof,
} from '../auth/utils/address-tokens.js';
import { toProviderLabel } from '../auth/utils/provider-labels.js';
import {
	EMAILS_COLLECTION,
	fetchEmailByAddress,
	selectAddressProofs,
	type StoredUserEmail,
} from '../auth/utils/stored-user-emails.js';
import {
	fetchIdentityByKindValue,
	IDENTITIES_COLLECTION,
	MAIL_LINK_IDENTITY_KIND,
} from '../auth/utils/stored-user-identities.js';

type AddressContext = {
	knex: Knex;
	schema: SchemaOverview;
	/** 305 A: holds the action hooks until the transaction of `knex` commits */
	bypassEmitAction?: MutationOptions['bypassEmitAction'];
};

export type AddressWriteContext = AddressContext & { requester: AuthEventRequester };

/**
 * An address its provider or its mailbox proved, added to the account. A
 * mailed link writes the mail-link identity proving it, once (180.1 A); an
 * SSO proof leaves its identity, pointing at the address, to the caller.
 * Returns the id of the address row.
 *
 * @throws AddressOnOtherAccountError when another account holds it
 */
export async function writeProvenAddress(
	context: AddressWriteContext,
	userId: string,
	address: string,
	proofIdentityKind: string,
): Promise<string> {
	const { bypassEmitAction } = context;
	const addressRow = await fetchEmailByAddress(context.knex, address);

	if (addressRow !== undefined && addressRow.user !== userId) { // bb-unit-only: two proofs at once
		throw await createHeldAddressError(context, addressRow);
	}

	const addressId = addressRow?.id ?? await systemEmailsService(context)
		.createOne({ user: userId, address }, { bypassEmitAction }) as string;

	if (proofIdentityKind !== MAIL_LINK_IDENTITY_KIND) {
		return addressId;
	}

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
		: await fetchIdentityByKindValue(context.knex, proofIdentityKind, addressId);

	// A proof of another row is refused by the unique (kind, value)
	if (knownMailLinkIdentity?.email !== addressId) {
		await systemIdentitiesService(context).createOne({
			user: userId,
			kind: MAIL_LINK_IDENTITY_KIND,
			// 244 C: the address itself would be found by a search of the identities
			value: addressId,
			email: addressId,
		}, { bypassEmitAction });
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
	context: AddressWriteContext,
	addressRow: StoredUserEmail,
	proofOptions: Omit<AddressProof, 'address' | 'providers'>,
): Promise<Error> {
	const { address } = addressRow;

	const accountProviders = await listAccountProviders(context.knex, addressRow.user);

	await recordAuthEvents(context, [{
		event: 'address_claim',
		address,
		from_user: addressRow.user,
	}]);

	return new AddressOnOtherAccountError({
		address,
		providers: accountProviders,
		canRegister: proofOptions.canRegister,
		proof: signAddressProof(
			{ address, providers: accountProviders, ...proofOptions },
			'5m',
		),
		...proofOptions.identity !== undefined && {
			provider: proofOptions.identity.kind,
		},
	});
}

/**
 * Takes an unverified address off its account, for the one that proved it:
 * the account is told, its next address turns contact (175 A: it may keep
 * none). The proving account's row is the caller's to write.
 */
export async function releaseAddress(
	trxContext: AddressContext,
	addressRow: StoredUserEmail,
): Promise<void> {
	const { bypassEmitAction } = trxContext;

	// 301 A: the identities pointing at the address leave with it
	await systemIdentitiesService(trxContext).deleteByQuery(
		{ filter: { email: { _eq: addressRow.id } }, limit: -1 },
		{ bypassLimits: true, bypassEmitAction },
	);

	// Past UserEmailsService, which keeps an account's last and contact address,
	// and flags none unverified on an account with a second factor (332 A)
	const addressesService = new ItemsService(EMAILS_COLLECTION, {
		knex: trxContext.knex,
		schema: trxContext.schema,
		accountability: null,
	});

	await addressesService.deleteOne(addressRow.id, { bypassEmitAction });

	if (addressRow.contact) {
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
			await addressesService
				.updateOne(nextRow.id, { contact: true }, { bypassEmitAction });
		}
	}

	await notifyAccount(trxContext, addressRow.user, {
		templateName: 'notification-address-released',
		data: { address: addressRow.address },
		describeCodedNotification: (notificationLanguage) => {
			return describeReleasedAddress(notificationLanguage, addressRow.address);
		},
	});
}

/**
 * Notifies the account `userId` in its own language, in the text of its
 * custom template if any (89 A)
 */
async function notifyAccount(
	trxContext: AddressContext,
	userId: string,
	notification: Omit<
		Parameters<typeof translateTemplateNotification>[0],
		'language'
	>,
): Promise<void> {
	const notificationLanguage = await readNotificationLanguage(
		trxContext.knex,
		userId,
	);

	await new NotificationsService({
		knex: trxContext.knex,
		schema: trxContext.schema,
		accountability: null,
	}).createOne({
		recipient: userId,
		...await translateTemplateNotification({
			...notification,
			language: notificationLanguage,
		}),
	}, { bypassEmitAction: trxContext.bypassEmitAction });
}

function describeReleasedAddress(
	notificationLanguage: MailLanguage,
	releasedAddress: string,
): NotificationText {
	if (notificationLanguage === 'fr') {
		return {
			subject: `${releasedAddress} a quitté votre compte`,
			message: `Le propriétaire de ${releasedAddress} a prouvé que cette`
				+ ' adresse est la sienne : elle est passée sur son compte. Le vôtre'
				+ ' garde tout le reste.',
		};
	}

	return {
		subject: `${releasedAddress} left your account`,
		message: `The owner of ${releasedAddress} proved it is theirs: it moved`
			+ ' to their account. Yours keeps everything else.',
	};
}

/** An address a delete takes proofs from, and every identity it removes */
export type RemovedAddressProof = {
	identityIds: string[];
	addressId: string;
	kind: string;
	isRemovedByOwner: boolean;
};

/**
 * 238.1 A: a removed login takes the contact address's last proof. The oldest
 * other proved address takes the contact, if any, and the account is told.
 * Runs in the delete's transaction, before the rows go, so the removed logins
 * prove nothing.
 *
 * @throws InvalidPayloadError when no address can take the contact from an
 * account with TFA on (433 A)
 */
export async function flagProvedAddressContact(
	trxContext: AddressContext,
	removedProof: RemovedAddressProof,
): Promise<void> {
	const { bypassEmitAction } = trxContext;

	const leftAddressRow: Pick<StoredUserEmail, 'user' | 'address' | 'contact'>
		| undefined = await trxContext.knex
		.select('user', 'address', 'contact')
		.from(EMAILS_COLLECTION)
		.where('id', removedProof.addressId)
		.first();

	if (!leftAddressRow?.contact) {
		return;
	}

	const keptProofRow: { id: string } | undefined = await trxContext.knex
		.select('id')
		.from(IDENTITIES_COLLECTION)
		.where('email', removedProof.addressId)
		.whereNotIn('id', removedProof.identityIds)
		.first();

	if (keptProofRow !== undefined) {
		return;
	}

	const nextRow: { id: string; address: string } | undefined = await trxContext
		.knex
		.select('id', 'address')
		.from(EMAILS_COLLECTION)
		.where('user', leftAddressRow.user)
		.whereExists(
			selectAddressProofs(trxContext.knex)
				.whereNotIn(`${IDENTITIES_COLLECTION}.id`, removedProof.identityIds),
		)
		.orderBy([
			{ column: 'date_created', order: 'asc' },
			{ column: 'id', order: 'asc' },
		])
		.first();

	if (nextRow === undefined
		&& await holdsSecondFactor(trxContext.knex, leftAddressRow.user)) {
		throw new InvalidPayloadError({
			reason: `The address ${JSON.stringify(removedProof.addressId)} would stay`
				+ ' the contact address unverified: disable TFA first',
		});
	}

	if (nextRow !== undefined) {
		await systemEmailsService(trxContext)
			.updateOne(nextRow.id, { contact: true }, { bypassEmitAction });
	}

	// 242 A: a mail-link proof is a clicked link, no login
	const removedProvider = removedProof.kind === MAIL_LINK_IDENTITY_KIND
		? null
		: toProviderLabel(removedProof.kind);

	await notifyAccount(trxContext, leftAddressRow.user, {
		templateName: nextRow === undefined
			? 'notification-contact-unproven'
			: 'notification-contact-moved',
		data: {
			address: leftAddressRow.address,
			nextAddress: nextRow?.address ?? null,
			provider: removedProvider,
			isRemovedByOwner: removedProof.isRemovedByOwner,
		},
		describeCodedNotification: (notificationLanguage) => {
			return describeUnprovenContact(
				notificationLanguage,
				removedProvider,
				removedProof.isRemovedByOwner,
				leftAddressRow.address,
				nextRow?.address,
			);
		},
	});
}

function describeUnprovenContact(
	notificationLanguage: MailLanguage,
	removedProvider: string | null,
	isRemovedByOwner: boolean,
	leftAddress: string,
	nextAddress: string | undefined,
): NotificationText {
	if (notificationLanguage === 'fr') {
		const removerText = isRemovedByOwner
			? 'Vous avez retiré'
			: 'Un administrateur a retiré';

		const removalText = removedProvider === null
			? `${removerText} la vérification de ${leftAddress}.`
			: `${removerText} ${removedProvider}, la dernière`
				+ ` connexion qui vérifiait ${leftAddress}.`;

		return nextAddress === undefined
			? {
				subject: `${leftAddress} n'est plus vérifiée`,
				message: `${removalText} Votre e-mail de contact ne reçoit plus de`
					+ ' mail tant que vous ne vérifiez pas une de vos adresses.',
			}
			: {
				subject: `Votre e-mail de contact est désormais ${nextAddress}`,
				message: `${removalText} Votre e-mail de contact devient`
					+ ` ${nextAddress}.`,
			};
	}

	const removerText = isRemovedByOwner
		? 'You removed'
		: 'An administrator removed';

	const removalText = removedProvider === null
		? `${removerText} the verification of ${leftAddress}.`
		: `${removerText} ${removedProvider}, the last login that`
			+ ` verified ${leftAddress}.`;

	return nextAddress === undefined
		? {
			subject: `${leftAddress} is no longer verified`,
			message: `${removalText} Your contact email gets no mail until you`
				+ ' verify one of your addresses.',
		}
		: {
			subject: `Your contact email is now ${nextAddress}`,
			message: `${removalText} Your contact email now becomes`
				+ ` ${nextAddress}.`,
		};
}

/**
 * 239.1 A: the address an identity renamed takes the contact flag from the
 * one it left, the provider vouching for the left one no more.
 */
export async function flagRenamedAddressContact(
	context: AddressContext,
	leftAddressId: string,
	renamedAddressId: string,
): Promise<void> {
	const leftAddressRow: Pick<StoredUserEmail, 'contact'> | undefined
		= await context.knex
			.select('contact')
			.from(EMAILS_COLLECTION)
			.where('id', leftAddressId)
			.first();

	if (!leftAddressRow?.contact) {
		return;
	}

	await systemEmailsService(context)
		.updateOne(
			renamedAddressId,
			{ contact: true },
			{ bypassEmitAction: context.bypassEmitAction },
		);
}

/**
 * The identity an address proof carries joins the account, pointing at the
 * address it proved. One the account holds already only points at it, and
 * hands it the contact of the address it leaves (239.1 A).
 *
 * @returns whether the account got a login it did not hold
 */
export async function joinProofIdentity(
	trxContext: AddressContext,
	userId: string,
	proofIdentity: NonNullable<AddressProof['identity']>,
	addressId: string,
): Promise<boolean> {
	const { kind, value } = proofIdentity;
	const { bypassEmitAction } = trxContext;

	const knownIdentity = await fetchIdentityByKindValue(
		trxContext.knex,
		kind,
		value,
	);

	if (knownIdentity?.user === userId) {
		await systemIdentitiesService(trxContext)
			.updateOne(knownIdentity.id, { email: addressId }, { bypassEmitAction });

		if (typeof knownIdentity.email === 'string'
			&& knownIdentity.email !== addressId) {
			await flagRenamedAddressContact(
				trxContext,
				knownIdentity.email,
				addressId,
			);
		}

		return false;
	}

	// Another account's identity is refused by the unique (kind, value)
	await systemIdentitiesService(trxContext)
		.createOne(
			{ user: userId, kind, value, email: addressId },
			{ bypassEmitAction },
		);

	return true;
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

	const linkedIdentityMail = await translateTemplateMail({
		templateName: 'identity-linked',
		language: await readSavedMailLanguage(context.knex, userId),
		subjects: {
			en: `${providerLabel} now logs in to your account`,
			fr: `Votre compte s'ouvre désormais avec ${providerLabel}`,
		},
		data: {
			url: toUserPageUrl('USER_ACCOUNT_URL', userId).toString(),
			provider: providerLabel,
			email: linkedIdentity.address,
		},
	});

	new MailService({ ...context, accountability: null })
		.send({
			to: otherRows.map(({ address }) => address),
			...linkedIdentityMail,
		})
		.catch((error) => {
			useLogger().error(error, 'Could not send the linked identity mail');
		});
}
