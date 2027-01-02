import { useLogger } from "../logger/index.js";
import { toUserPageUrl } from "../utils/user-page-url.js";
import { IDENTITIES_COLLECTION, MAIL_LINK_IDENTITY_KIND, fetchIdentityByKindValue } from "../auth/utils/stored-user-identities.js";
import { EMAILS_COLLECTION, fetchEmailByAddress, selectAddressProofs } from "../auth/utils/stored-user-emails.js";
import { ItemsService } from "./items.js";
import { holdsSecondFactor } from "./tfa.js";
import { MailService } from "./mail/index.js";
import { recordAuthEvents } from "./auth-events.js";
import { readNotificationLanguage, readSavedMailLanguage, translateTemplateMail } from "./mail/language.js";
import { translateTemplateNotification } from "./mail/notification-templates.js";
import { toProviderLabel } from "../auth/utils/provider-labels.js";
import { listAccountProviders } from "../auth/utils/account-logins.js";
import { AddressOnOtherAccountError } from "../auth/utils/address-errors.js";
import { signAddressProof } from "../auth/utils/address-tokens.js";
import { systemIdentitiesService } from "./user-identities.js";
import { systemEmailsService } from "./user-emails.js";
import { NotificationsService } from "./notifications.js";
import { InvalidPayloadError } from "@directus/errors";

//#region src/services/proven-addresses.ts
/**
* An address its provider or its mailbox proved, added to the account. A
* mailed link writes the mail-link identity proving it, once (180.1 A); an
* SSO proof leaves its identity, pointing at the address, to the caller.
* Returns the id of the address row.
*
* @throws AddressOnOtherAccountError when another account holds it
*/
async function writeProvenAddress(context, userId, address, proofIdentityKind) {
	const { bypassEmitAction } = context;
	const addressRow = await fetchEmailByAddress(context.knex, address);
	if (addressRow !== void 0 && addressRow.user !== userId) throw await createHeldAddressError(context, addressRow);
	const addressId = addressRow?.id ?? await systemEmailsService(context).createOne({
		user: userId,
		address
	}, { bypassEmitAction });
	if (proofIdentityKind !== MAIL_LINK_IDENTITY_KIND) return addressId;
	if (addressRow !== void 0) await context.knex.select("id").from(EMAILS_COLLECTION).where("id", addressId).forUpdate();
	if ((addressRow === void 0 ? void 0 : await fetchIdentityByKindValue(context.knex, proofIdentityKind, addressId))?.email !== addressId) await systemIdentitiesService(context).createOne({
		user: userId,
		kind: MAIL_LINK_IDENTITY_KIND,
		value: addressId,
		email: addressId
	}, { bypassEmitAction });
	return addressId;
}
/** 180.1 A: another account proved the address first, nothing to offer */
async function createHeldAddressError(context, addressRow) {
	return new AddressOnOtherAccountError({
		address: addressRow.address,
		providers: await listAccountProviders(context.knex, addressRow.user)
	});
}
/**
* 173.1 A: someone proved an address another account holds unverified. Logs
* the claim, then offers to log in to that account, or to take the address.
*/
async function recordClaimAndCreateHeldAddressError(context, addressRow, proofOptions) {
	const { address } = addressRow;
	const accountProviders = await listAccountProviders(context.knex, addressRow.user);
	await recordAuthEvents(context, [{
		event: "address_claim",
		address,
		from_user: addressRow.user
	}]);
	return new AddressOnOtherAccountError({
		address,
		providers: accountProviders,
		canRegister: proofOptions.canRegister,
		proof: signAddressProof({
			address,
			providers: accountProviders,
			...proofOptions
		}, "5m"),
		...proofOptions.identity !== void 0 && { provider: proofOptions.identity.kind }
	});
}
/**
* Takes an unverified address off its account, for the one that proved it:
* the account is told, its next address turns contact (175 A: it may keep
* none). The proving account's row is the caller's to write.
*/
async function releaseAddress(trxContext, addressRow) {
	const { bypassEmitAction } = trxContext;
	await systemIdentitiesService(trxContext).deleteByQuery({
		filter: { email: { _eq: addressRow.id } },
		limit: -1
	}, {
		bypassLimits: true,
		bypassEmitAction
	});
	const addressesService = new ItemsService(EMAILS_COLLECTION, {
		knex: trxContext.knex,
		schema: trxContext.schema,
		accountability: null
	});
	await addressesService.deleteOne(addressRow.id, { bypassEmitAction });
	if (addressRow.contact) {
		const nextRow = await trxContext.knex.select("id").from(EMAILS_COLLECTION).where("user", addressRow.user).orderByRaw("EXISTS ? desc", [selectAddressProofs(trxContext.knex)]).orderBy([{
			column: "date_created",
			order: "asc"
		}, {
			column: "id",
			order: "asc"
		}]).first();
		if (nextRow !== void 0) await addressesService.updateOne(nextRow.id, { contact: true }, { bypassEmitAction });
	}
	await notifyAccount(trxContext, addressRow.user, {
		templateName: "notification-address-released",
		data: { address: addressRow.address },
		describeCodedNotification: (notificationLanguage) => {
			return describeReleasedAddress(notificationLanguage, addressRow.address);
		}
	});
}
/**
* Notifies the account `userId` in its own language, in the text of its
* custom template if any (89 A)
*/
async function notifyAccount(trxContext, userId, notification) {
	const notificationLanguage = await readNotificationLanguage(trxContext.knex, userId);
	await new NotificationsService({
		knex: trxContext.knex,
		schema: trxContext.schema,
		accountability: null
	}).createOne({
		recipient: userId,
		...await translateTemplateNotification({
			...notification,
			language: notificationLanguage
		})
	}, { bypassEmitAction: trxContext.bypassEmitAction });
}
function describeReleasedAddress(notificationLanguage, releasedAddress) {
	if (notificationLanguage === "fr") return {
		subject: `${releasedAddress} a quitté votre compte`,
		message: `Le propriétaire de ${releasedAddress} a prouvé que cette adresse est la sienne : elle est passée sur son compte. Le vôtre garde tout le reste.`
	};
	return {
		subject: `${releasedAddress} left your account`,
		message: `The owner of ${releasedAddress} proved it is theirs: it moved to their account. Yours keeps everything else.`
	};
}
/**
* 238.1 A: a removed login takes the contact address's last proof. The oldest
* other proved address takes the contact, if any, and the account is told.
* Runs in the delete's transaction, before the rows go, so the removed logins
* prove nothing.
*
* @throws InvalidPayloadError when no address can take the contact from an
* account with TFA on (433 A)
*/
async function flagProvedAddressContact(trxContext, removedProof) {
	const { bypassEmitAction } = trxContext;
	const leftAddressRow = await trxContext.knex.select("user", "address", "contact").from(EMAILS_COLLECTION).where("id", removedProof.addressId).first();
	if (!leftAddressRow?.contact) return;
	if (await trxContext.knex.select("id").from(IDENTITIES_COLLECTION).where("email", removedProof.addressId).whereNotIn("id", removedProof.identityIds).first() !== void 0) return;
	const nextRow = await trxContext.knex.select("id", "address").from(EMAILS_COLLECTION).where("user", leftAddressRow.user).whereExists(selectAddressProofs(trxContext.knex).whereNotIn(`${IDENTITIES_COLLECTION}.id`, removedProof.identityIds)).orderBy([{
		column: "date_created",
		order: "asc"
	}, {
		column: "id",
		order: "asc"
	}]).first();
	if (nextRow === void 0 && await holdsSecondFactor(trxContext.knex, leftAddressRow.user)) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(removedProof.addressId)} would stay the contact address unverified: disable TFA first` });
	if (nextRow !== void 0) await systemEmailsService(trxContext).updateOne(nextRow.id, { contact: true }, { bypassEmitAction });
	const removedProvider = removedProof.kind === MAIL_LINK_IDENTITY_KIND ? null : toProviderLabel(removedProof.kind);
	await notifyAccount(trxContext, leftAddressRow.user, {
		templateName: nextRow === void 0 ? "notification-contact-unproven" : "notification-contact-moved",
		data: {
			address: leftAddressRow.address,
			nextAddress: nextRow?.address ?? null,
			provider: removedProvider,
			isRemovedByOwner: removedProof.isRemovedByOwner
		},
		describeCodedNotification: (notificationLanguage) => {
			return describeUnprovenContact(notificationLanguage, removedProvider, removedProof.isRemovedByOwner, leftAddressRow.address, nextRow?.address);
		}
	});
}
function describeUnprovenContact(notificationLanguage, removedProvider, isRemovedByOwner, leftAddress, nextAddress) {
	if (notificationLanguage === "fr") {
		const removerText$1 = isRemovedByOwner ? "Vous avez retiré" : "Un administrateur a retiré";
		const removalText$1 = removedProvider === null ? `${removerText$1} la vérification de ${leftAddress}.` : `${removerText$1} ${removedProvider}, la dernière connexion qui vérifiait ${leftAddress}.`;
		return nextAddress === void 0 ? {
			subject: `${leftAddress} n'est plus vérifiée`,
			message: `${removalText$1} Votre e-mail de contact ne reçoit plus de mail tant que vous ne vérifiez pas une de vos adresses.`
		} : {
			subject: `Votre e-mail de contact est désormais ${nextAddress}`,
			message: `${removalText$1} Votre e-mail de contact devient ${nextAddress}.`
		};
	}
	const removerText = isRemovedByOwner ? "You removed" : "An administrator removed";
	const removalText = removedProvider === null ? `${removerText} the verification of ${leftAddress}.` : `${removerText} ${removedProvider}, the last login that verified ${leftAddress}.`;
	return nextAddress === void 0 ? {
		subject: `${leftAddress} is no longer verified`,
		message: `${removalText} Your contact email gets no mail until you verify one of your addresses.`
	} : {
		subject: `Your contact email is now ${nextAddress}`,
		message: `${removalText} Your contact email now becomes ${nextAddress}.`
	};
}
/**
* 239.1 A: the address an identity renamed takes the contact flag from the
* one it left, the provider vouching for the left one no more.
*/
async function flagRenamedAddressContact(context, leftAddressId, renamedAddressId) {
	if (!(await context.knex.select("contact").from(EMAILS_COLLECTION).where("id", leftAddressId).first())?.contact) return;
	await systemEmailsService(context).updateOne(renamedAddressId, { contact: true }, { bypassEmitAction: context.bypassEmitAction });
}
/**
* The identity an address proof carries joins the account, pointing at the
* address it proved. One the account holds already only points at it, and
* hands it the contact of the address it leaves (239.1 A).
*
* @returns whether the account got a login it did not hold
*/
async function joinProofIdentity(trxContext, userId, proofIdentity, addressId) {
	const { kind, value } = proofIdentity;
	const { bypassEmitAction } = trxContext;
	const knownIdentity = await fetchIdentityByKindValue(trxContext.knex, kind, value);
	if (knownIdentity?.user === userId) {
		await systemIdentitiesService(trxContext).updateOne(knownIdentity.id, { email: addressId }, { bypassEmitAction });
		if (typeof knownIdentity.email === "string" && knownIdentity.email !== addressId) await flagRenamedAddressContact(trxContext, knownIdentity.email, addressId);
		return false;
	}
	await systemIdentitiesService(trxContext).createOne({
		user: userId,
		kind,
		value,
		email: addressId
	}, { bypassEmitAction });
	return true;
}
/**
* 173.2.1 A: an identity joined the account by its address alone. Told to the
* account's other verified addresses.
*/
async function mailLinkedIdentity(context, userId, linkedIdentity) {
	const otherRows = await context.knex.select("address").from(EMAILS_COLLECTION).where("user", userId).whereExists(selectAddressProofs(context.knex)).whereRaw("LOWER(??) <> LOWER(?)", ["address", linkedIdentity.address]);
	if (otherRows.length === 0) return;
	const providerLabel = toProviderLabel(linkedIdentity.provider);
	const linkedIdentityMail = await translateTemplateMail({
		templateName: "identity-linked",
		language: await readSavedMailLanguage(context.knex, userId),
		subjects: {
			en: `${providerLabel} now logs in to your account`,
			fr: `Votre compte s'ouvre désormais avec ${providerLabel}`
		},
		data: {
			url: toUserPageUrl("USER_ACCOUNT_URL", userId).toString(),
			provider: providerLabel,
			email: linkedIdentity.address
		}
	});
	new MailService({
		...context,
		accountability: null
	}).send({
		to: otherRows.map(({ address }) => address),
		...linkedIdentityMail
	}).catch((error) => {
		useLogger().error(error, "Could not send the linked identity mail");
	});
}

//#endregion
export { createHeldAddressError, flagProvedAddressContact, flagRenamedAddressContact, joinProofIdentity, mailLinkedIdentity, recordClaimAndCreateHeldAddressError, releaseAddress, writeProvenAddress };