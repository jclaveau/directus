import { useLogger } from "../logger/index.js";
import { Url } from "../utils/url.js";
import { isUrlAllowedOrUserPage, toUserPageUrl } from "../utils/user-page-url.js";
import { EMAILS_COLLECTION, fetchEmailByAddress } from "../auth/utils/user-emails.js";
import { transaction } from "../utils/transaction.js";
import database_default from "../database/index.js";
import { refuseStaleReauthentication } from "../auth/utils/reauthentication.js";
import { AUTH_EVENTS_COLLECTION, recordAuthEvents } from "./auth-events.js";
import { AddressVerifiedOnOtherAccountError, AddressVerifiedOnThisAccountError, refuseInvalidEmails } from "./user-emails.js";
import { AuthenticationService } from "./authentication.js";
import { MailService } from "./mail/index.js";
import { spendAddressMail } from "../auth/utils/address-mail-limiter.js";
import { AccountLoginRequiredError } from "../auth/utils/address-errors.js";
import { listAccountProviders, readAddressProof, readAddressVerification, signAddressVerification } from "../auth/utils/address-tokens.js";
import { readMailLanguage, readTemplateLanguage } from "./mail/language.js";
import { UsersService, readAddressRegistrationOrRefuse } from "./users.js";
import { createHeldAddressError, joinProofIdentity, recordClaimAndCreateHeldAddressError, releaseAddress, writeProvenAddress } from "../auth/utils/proven-addresses.js";
import { useEnv } from "@directus/env";
import { ForbiddenError, InvalidCredentialsError, InvalidPayloadError, ServiceUnavailableError } from "@directus/errors";

//#region src/services/address-proofs.ts
/**
* The addresses proven by a mailed link or an SSO login: what adds them to an
* account, verifies them there, or takes them back from another one.
*/
var AddressProofsService = class {
	knex;
	schema;
	accountability;
	constructor(options) {
		this.knex = options.knex ?? database_default();
		this.schema = options.schema;
		this.accountability = options.accountability ?? null;
	}
	/**
	* 179.1 A: mails a link to the address and writes no row, the click does.
	* An address the account holds unverified gets its link again.
	*
	* @throws ReauthenticationRequiredError on an address new to the session's
	* own account
	* @throws AddressVerifiedOnThisAccountError on an address verified already
	* @throws AddressVerifiedOnOtherAccountError on one verified by another account
	* @throws HitRateLimitError past the account's mail budget
	* @throws ServiceUnavailableError when the mail is not sent
	*/
	async mailAddressVerification(userId, address, verificationUrl) {
		refuseUnlistedVerificationUrl(verificationUrl);
		refuseInvalidEmails([address]);
		const addressRow = await fetchEmailByAddress(this.knex, address);
		if (!(addressRow?.user === userId && !addressRow.verified)) await refuseStaleReauthentication(this.knex, this.accountability, [userId]);
		if (addressRow?.verified) throw new (addressRow.user === userId ? AddressVerifiedOnThisAccountError : AddressVerifiedOnOtherAccountError)({
			collection: EMAILS_COLLECTION,
			field: "address",
			value: address
		});
		await spendAddressMail(this, userId);
		const token = signAddressVerification({
			user: userId,
			address,
			flow: "add"
		});
		const mailedUrl = verificationUrl === null ? toUserPageUrl("USER_VERIFY_EMAIL_URL", ["admin", "verify-email"]) : new Url(verificationUrl);
		const mailLanguage = await readTemplateLanguage("address-verification", await readMailLanguage(this.knex, userId));
		try {
			await new MailService({
				schema: this.schema,
				knex: this.knex,
				accountability: null
			}).send({
				to: address,
				subject: {
					en: "Verify your email address",
					fr: "Vérifiez votre adresse e-mail"
				}[mailLanguage],
				template: {
					name: "address-verification",
					language: mailLanguage,
					data: { url: mailedUrl.setQuery("token", token).toString() }
				}
			});
		} catch (mailError) {
			useLogger().error(mailError, "Could not send address verification mail");
			throw new ServiceUnavailableError({
				service: "email",
				reason: "Could not send the verification mail"
			});
		}
	}
	/**
	* 185 A: a mailed link verifies the address for someone who also holds the
	* account. Clicking twice succeeds twice (180.1 A).
	*
	* @throws AccountLoginRequiredError without the account's session or password
	* @throws InvalidPayloadError on an address removed since the mail (180.2 A)
	* @throws AddressOnOtherAccountError on an address another account holds
	*/
	async verifyAddress(token, password) {
		const { user, address, flow, mailedAt } = readAddressVerification(token);
		await this.refuseForeignAccount(user, password);
		const addressRow = await fetchEmailByAddress(this.knex, address);
		if (addressRow !== void 0 && addressRow.user !== user) {
			if (flow === "sign-up" || addressRow.verified) throw await createHeldAddressError(this, addressRow);
			await this.refuseRemovedAddress(user, address, mailedAt);
			if (this.accountability?.user !== user) {
				await this.writeTakeBack(user, address);
				return;
			}
			throw await recordClaimAndCreateHeldAddressError(this, addressRow, {
				takeBackTo: user,
				canRegister: false
			});
		}
		if (addressRow === void 0) {
			await this.refuseRemovedAddress(user, address, mailedAt);
			if (flow === "sign-up") throw new InvalidPayloadError({ reason: "Invalid verification code" });
		}
		if (addressRow?.verified) return;
		await transaction(this.knex, async (trx) => {
			const trxContext = {
				knex: trx,
				schema: this.schema
			};
			await writeProvenAddress(trxContext, user, address);
			await activateRegisteredUser(trxContext, user);
		});
	}
	/**
	* 173.1 A: the owner of the account holding the address logs in to it. The
	* address turns verified, the SSO identity that proved it joins.
	*
	* @throws AccountLoginRequiredError without the account's session or password
	* @throws InvalidPayloadError when no account holds the address any more
	*/
	async verifyProvenAddress(proof, password) {
		const { address, identity } = readAddressProof(proof);
		const addressRow = await fetchEmailByAddress(this.knex, address);
		if (addressRow === void 0) throw new InvalidPayloadError({ reason: `No account holds ${JSON.stringify(address)} any more` });
		await this.refuseForeignAccount(addressRow.user, password);
		if (password === null) await refuseStaleReauthentication(this.knex, this.accountability, [addressRow.user]);
		await transaction(this.knex, async (trx) => {
			const trxContext = {
				knex: trx,
				schema: this.schema
			};
			const addressId = await writeProvenAddress(trxContext, addressRow.user, address);
			await activateRegisteredUser(trxContext, addressRow.user);
			if (identity === void 0) return;
			await joinProofIdentity(trxContext, addressRow.user, identity, addressId);
			await recordAuthEvents(trxContext, [{
				event: "identity_link",
				address,
				to_user: addressRow.user
			}]);
		});
	}
	/**
	* 173.1 A, 187 A: a new account for the one who proved the address. An
	* account holding it unverified loses it.
	*
	* @throws ForbiddenError when public registration is closed
	* @throws InvalidPayloadError without a password nor an SSO identity
	* @throws AddressOnOtherAccountError when the address was verified since
	*/
	async registerProvenAddress(proof, password) {
		const { address, identity, canRegister } = readAddressProof(proof);
		if (!canRegister) throw new ForbiddenError({ reason: "Invalid payload" });
		const registerProvider = identity?.kind.toUpperCase() ?? "EMAIL";
		const settings = await readAddressRegistrationOrRefuse(this, address, useEnv()[`AUTH_${registerProvider}_ALLOW_PUBLIC_REGISTRATION`]);
		if (identity === void 0 && password === null) throw new InvalidPayloadError({ reason: "A new account without an external provider needs a \"password\"" });
		return await transaction(this.knex, async (trx) => {
			const trxContext = {
				knex: trx,
				schema: this.schema
			};
			const addressRow = await fetchEmailByAddress(trx, address);
			if (addressRow?.verified) throw await createHeldAddressError(trxContext, addressRow);
			if (addressRow !== void 0) await releaseAddress(trxContext, addressRow);
			const createdId = await new UsersService(trxContext).createOne({
				role: settings.public_registration_role,
				status: "active",
				...identity?.account,
				...password !== null && { password },
				emails: [{
					address,
					primary: true,
					verified: true
				}]
			});
			if (identity !== void 0) await joinProofIdentity(trxContext, createdId, identity, (await fetchEmailByAddress(trx, address)).id);
			await recordAuthEvents(trxContext, [{
				event: "address_register",
				address,
				to_user: createdId
			}, ...addressRow === void 0 ? [] : [{
				event: "address_take_back",
				address,
				from_user: addressRow.user,
				to_user: createdId
			}]]);
			return createdId;
		});
	}
	/**
	* 173.1 A: the address a link or an add of the session's account proved
	* leaves the account holding it unverified.
	*
	* @throws ForbiddenError on a proof another account asked
	* @throws ReauthenticationRequiredError
	* @throws AddressOnOtherAccountError when the address was verified since
	*/
	async takeBackUnverifiedAddress(proof) {
		const { address, identity, takeBackTo } = readAddressProof(proof);
		if (takeBackTo === void 0 || this.accountability?.user !== takeBackTo) throw new ForbiddenError({ reason: `Another account asked to add ${JSON.stringify(address)}` });
		await refuseStaleReauthentication(this.knex, this.accountability, [takeBackTo]);
		await this.writeTakeBack(takeBackTo, address, identity);
	}
	/**
	* The address leaves the account holding it unverified for `takeBackTo`.
	*
	* @throws AddressOnOtherAccountError when the address was verified since
	*/
	async writeTakeBack(takeBackTo, address, identity) {
		await transaction(this.knex, async (trx) => {
			const trxContext = {
				knex: trx,
				schema: this.schema
			};
			const addressRow = await fetchEmailByAddress(trx, address);
			const isHeldElsewhere = addressRow !== void 0 && addressRow.user !== takeBackTo;
			if (isHeldElsewhere && addressRow.verified) throw await createHeldAddressError(trxContext, addressRow);
			if (isHeldElsewhere) {
				await releaseAddress(trxContext, addressRow);
				await recordAuthEvents(trxContext, [{
					event: "address_take_back",
					address,
					from_user: addressRow.user,
					to_user: takeBackTo
				}]);
			}
			const addressId = await writeProvenAddress(trxContext, takeBackTo, address);
			if (identity !== void 0) await joinProofIdentity(trxContext, takeBackTo, identity, addressId);
		});
	}
	/**
	* The request holds the account: its session's, or sends its password.
	*
	* @throws AccountLoginRequiredError naming the account's providers
	* @throws InvalidCredentialsError on a wrong password or a suspended account
	*/
	async refuseForeignAccount(userId, password) {
		if (this.accountability?.user === userId) return;
		if (password === null) throw new AccountLoginRequiredError({ providers: await listAccountProviders(this.knex, userId) });
		const accountRow = await this.knex.select("status").from("directus_users").where("id", userId).first();
		if (!["active", "unverified"].includes(accountRow?.status ?? "")) throw new InvalidCredentialsError();
		await new AuthenticationService({
			knex: this.knex,
			schema: this.schema
		}).verifyPassword(userId, password);
	}
	async refuseRemovedAddress(userId, address, mailedAt) {
		if (await this.knex.select("id").from(AUTH_EVENTS_COLLECTION).where({
			event: "address_remove",
			from_user: userId
		}).andWhere("date", ">", mailedAt).whereRaw("LOWER(??) = LOWER(?)", ["address", address]).first() !== void 0) throw new InvalidPayloadError({ reason: `${JSON.stringify(address)} was removed from your account after this mail was sent. Add it again to get a new link` });
	}
};
/** Point 132 A: a mail links only to a front-end url the admin listed */
function refuseUnlistedVerificationUrl(verificationUrl) {
	if (verificationUrl !== null && isUrlAllowedOrUserPage(verificationUrl, useEnv()["USER_IDENTITY_VERIFY_URL_ALLOW_LIST"], "USER_VERIFY_EMAIL_URL") === false) throw new InvalidPayloadError({ reason: `URL ${JSON.stringify(verificationUrl)} can't be used to verify addresses` });
}
/** `public_registration_verify_email`: the account waited for its link */
async function activateRegisteredUser(trxContext, userId) {
	if (await trxContext.knex.select("id").from("directus_users").where({
		id: userId,
		status: "unverified"
	}).first() !== void 0) await new UsersService(trxContext).updateOne(userId, { status: "active" });
}

//#endregion
export { AddressProofsService };