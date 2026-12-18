import { useLogger } from "../../logger/index.js";
import { toUserPageUrl } from "../../utils/user-page-url.js";
import { EMAILS_COLLECTION, fetchEmailByAddress } from "./user-emails.js";
import { fetchIdentityByKindValue } from "./user-identities.js";
import { ItemsService } from "../../services/items.js";
import { recordAuthEvents } from "../../services/auth-events.js";
import { systemEmailsService } from "../../services/user-emails.js";
import { MailService } from "../../services/mail/index.js";
import { toProviderLabel } from "./provider-labels.js";
import { AddressOnOtherAccountError } from "./address-errors.js";
import { listAccountProviders, signAddressProof } from "./address-tokens.js";
import { readSavedMailLanguage, readTemplateLanguage } from "../../services/mail/language.js";
import { systemIdentitiesService } from "../../services/user-identities.js";
import { NotificationsService } from "../../services/notifications.js";

//#region src/auth/utils/proven-addresses.ts
/**
* An address its provider or its mailbox proved, written verified on the
* account. Returns the id of its row.
*
* @throws AddressOnOtherAccountError when another account holds it
*/
async function writeProvenAddress(context, userId, address) {
	const addressRow = await fetchEmailByAddress(context.knex, address);
	if (addressRow === void 0) return await systemEmailsService(context).createOne({
		user: userId,
		address,
		verified: true
	});
	if (addressRow.user !== userId) throw await createHeldAddressError(context, addressRow);
	if (!addressRow.verified) await systemEmailsService(context).updateOne(addressRow.id, { verified: true });
	return addressRow.id;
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
	const providers = await listAccountProviders(context.knex, addressRow.user);
	await recordAuthEvents(context, [{
		event: "address_claim",
		address,
		from_user: addressRow.user
	}]);
	return new AddressOnOtherAccountError({
		address,
		providers,
		canRegister: proofOptions.canRegister,
		proof: signAddressProof({
			address,
			providers,
			...proofOptions
		}, "5m"),
		...proofOptions.identity !== void 0 && { provider: proofOptions.identity.kind }
	});
}
/**
* Takes an unverified address off its account, for the one that proved it:
* the account is told, its next address turns primary (175 A: it may keep
* none). The proving account's row is the caller's to write.
*/
async function releaseAddress(trxContext, addressRow) {
	await new ItemsService(EMAILS_COLLECTION, {
		knex: trxContext.knex,
		schema: trxContext.schema,
		accountability: null
	}).deleteOne(addressRow.id);
	if (addressRow.primary) {
		const nextRow = await trxContext.knex.select("id").from(EMAILS_COLLECTION).where("user", addressRow.user).orderBy([
			{
				column: "verified",
				order: "desc"
			},
			{
				column: "date_created",
				order: "asc"
			},
			{
				column: "id",
				order: "asc"
			}
		]).first();
		if (nextRow !== void 0) await systemEmailsService(trxContext).updateOne(nextRow.id, { primary: true });
	}
	await new NotificationsService({
		knex: trxContext.knex,
		schema: trxContext.schema,
		accountability: null
	}).createOne({
		recipient: addressRow.user,
		subject: `${addressRow.address} left your account`,
		message: `The owner of ${addressRow.address} proved it is theirs: it moved to their account. Yours keeps everything else.`
	});
}
/**
* The identity an address proof carries joins the account, pointing at the
* address it proved. One the account holds already only points at it.
*/
async function joinProofIdentity(trxContext, userId, proofIdentity, addressId) {
	const { kind, value } = proofIdentity;
	const knownIdentity = await fetchIdentityByKindValue(trxContext.knex, kind, value);
	if (knownIdentity?.user === userId) {
		await systemIdentitiesService(trxContext).updateOne(knownIdentity.id, { email: addressId });
		return;
	}
	await systemIdentitiesService(trxContext).createOne({
		user: userId,
		kind,
		value,
		email: addressId
	});
}
/**
* 173.2.1 A: an identity joined the account by its address alone. Told to the
* account's other verified addresses.
*/
async function mailLinkedIdentity(context, userId, linkedIdentity) {
	const otherRows = await context.knex.select("address").from(EMAILS_COLLECTION).where({
		user: userId,
		verified: true
	}).whereRaw("LOWER(??) <> LOWER(?)", ["address", linkedIdentity.address]);
	if (otherRows.length === 0) return;
	const providerLabel = toProviderLabel(linkedIdentity.provider);
	const mailLanguage = await readTemplateLanguage("identity-linked", await readSavedMailLanguage(context.knex, userId));
	new MailService({
		...context,
		accountability: null
	}).send({
		to: otherRows.map(({ address }) => address),
		subject: {
			en: `${providerLabel} now logs in to your account`,
			fr: `Votre compte s'ouvre désormais avec ${providerLabel}`
		}[mailLanguage],
		template: {
			name: "identity-linked",
			language: mailLanguage,
			data: {
				url: toUserPageUrl("USER_ACCOUNT_URL", [
					"admin",
					"users",
					userId
				]).toString(),
				provider: providerLabel,
				email: linkedIdentity.address
			}
		}
	}).catch((error) => {
		useLogger().error(error, "Could not send the linked identity mail");
	});
}

//#endregion
export { createHeldAddressError, joinProofIdentity, mailLinkedIdentity, recordClaimAndCreateHeldAddressError, releaseAddress, writeProvenAddress };