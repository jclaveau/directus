import { InvalidPayloadError } from "@directus/errors";

//#region src/utils/masked-secrets.ts
/** What a `conceal` field reads as, an export of it included */
const MASKED_SECRET = "**********";
const USER_SECRET_FIELDS = [
	"password",
	"token",
	"tfa_secret"
];
/**
* 247 C: a mask sent back is no value to hash or store.
*
* @throws InvalidPayloadError naming the first field holding one
*/
function refuseMaskedSecrets(sentRows, secretFields) {
	for (const sentRow of sentRows) {
		const maskedField = secretFields.find((secretField) => {
			return sentRow[secretField] === MASKED_SECRET;
		});
		if (maskedField !== void 0) throw new InvalidPayloadError({ reason: `${JSON.stringify(maskedField)} holds the mask of a secret, not its value: leave it out` });
	}
}

//#endregion
export { MASKED_SECRET, USER_SECRET_FIELDS, refuseMaskedSecrets };