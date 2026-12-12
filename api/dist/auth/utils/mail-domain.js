import { useEnv } from "@directus/env";
import { InvalidPayloadError, ServiceUnavailableError } from "@directus/errors";
import { domainToASCII } from "node:url";
import { resolveMx } from "node:dns/promises";

//#region src/auth/utils/mail-domain.ts
/** The DNS answers telling the domain, or its MX record, does not exist */
const NO_RECORD_CODES = ["ENOTFOUND", "ENODATA"];
/**
* 172.1 A: refuses an address whose domain can't receive mail: no such domain,
* no MX record, or a null MX (RFC 7505).
*
* `eve@gmail.fr` → `"gmail.fr" receives no mail.`
*
* @throws InvalidPayloadError naming the domain
* @throws ServiceUnavailableError when the DNS server doesn't answer
*/
async function refuseUnmailableDomain(address) {
	if (useEnv()["AUTH_EMAIL_CHECK_DOMAIN"] === false) return;
	const mailDomain = address.slice(address.lastIndexOf("@") + 1);
	if (!await receivesMail(mailDomain)) throw new InvalidPayloadError({ reason: `${JSON.stringify(mailDomain)} receives no mail` });
}
async function receivesMail(mailDomain) {
	try {
		return (await resolveMx(domainToASCII(mailDomain))).some(({ exchange }) => {
			return exchange !== "" && exchange !== ".";
		});
	} catch (error) {
		if (NO_RECORD_CODES.includes(error.code)) return false;
		throw new ServiceUnavailableError({
			service: "dns",
			reason: `Could not check that ${JSON.stringify(mailDomain)} receives mail: ${JSON.stringify(error.code ?? error.message)}`
		});
	}
}

//#endregion
export { refuseUnmailableDomain };