import { fetchContactEmail, isAddressProven } from "../auth/utils/stored-user-emails.js";
import database_default from "../database/index.js";
import { ItemsService } from "./items.js";
import { InvalidPayloadError } from "@directus/errors";
import { authenticator } from "otplib";

//#region src/services/tfa.ts
async function holdsSecondFactor(knex, userId) {
	const accountRow = await knex.select("tfa_secret").from("directus_users").where("id", userId).first();
	return Boolean(accountRow?.tfa_secret);
}
var TFAService = class {
	knex;
	schema;
	itemsService;
	constructor(options) {
		this.knex = options.knex || database_default();
		this.schema = options.schema;
		this.itemsService = new ItemsService("directus_users", options);
	}
	async verifyOTP(key, otp, secret) {
		if (secret) return authenticator.check(otp, secret);
		const user = await this.knex.select("tfa_secret").from("directus_users").where({ id: key }).first();
		if (!user?.tfa_secret) throw new InvalidPayloadError({ reason: `User "${key}" doesn't have TFA enabled` });
		return authenticator.check(otp, user.tfa_secret);
	}
	/**
	* 329 A: a reset keeps the TFA secret (328 A), so one set by who signed up with
	* the address of someone else would lock its owner out.
	*
	* @throws InvalidPayloadError on an account without a contact address, or with
	* one nobody verified, another of its addresses being verified or not
	*/
	async readProvenContactAddress(key) {
		const contactRow = await fetchContactEmail(this.knex, String(key));
		if (!contactRow) throw new InvalidPayloadError({ reason: "User must have a valid email to enable TFA" });
		if (!await isAddressProven(this.knex, contactRow.id)) throw new InvalidPayloadError({ reason: "Verify your contact address before enabling TFA" });
		return contactRow.address;
	}
	async generateTFA(key) {
		if ((await this.knex.select("tfa_secret").from("directus_users").where({ id: key }).first())?.tfa_secret !== null) throw new InvalidPayloadError({ reason: "TFA Secret is already set for this user" });
		const contactAddress = await this.readProvenContactAddress(key);
		const secret = authenticator.generateSecret();
		const project = await this.knex.select("project_name").from("directus_settings").limit(1).first();
		return {
			secret,
			url: authenticator.keyuri(contactAddress, project?.project_name || "Directus", secret)
		};
	}
	/**
	* Locks no address row: a delete of the contact address's last proof committing
	* between the check and the write leaves TFA on an unverified contact.
	*/
	async enableTFA(key, otp, secret) {
		if ((await this.knex.select("tfa_secret").from("directus_users").where({ id: key }).first())?.tfa_secret !== null) throw new InvalidPayloadError({ reason: "TFA Secret is already set for this user" });
		await this.readProvenContactAddress(key);
		if (!authenticator.check(otp, secret)) throw new InvalidPayloadError({ reason: `"otp" is invalid` });
		await this.itemsService.updateOne(key, { tfa_secret: secret });
	}
	async disableTFA(key) {
		await this.itemsService.updateOne(key, { tfa_secret: null });
	}
};

//#endregion
export { TFAService, holdsSecondFactor };