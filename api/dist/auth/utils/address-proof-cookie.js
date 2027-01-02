import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from "../../constants.js";
import { toProviderLabel } from "./provider-labels.js";
import { ProofOfOtherBrowserError } from "./address-errors.js";
import { readAddressProof } from "./address-tokens.js";
import { ErrorCode, isDirectusError } from "@directus/errors";
import { createHash } from "node:crypto";

//#region src/auth/utils/address-proof-cookie.ts
/** 452 A: the browser an SSO login minted a proof in holds its digest */
const ADDRESS_PROOF_COOKIE_NAME = "directus_address_proof";
function digestAddressProof(proof) {
	return createHash("sha256").update(proof).digest("base64url");
}
/**
* 452 A: the response of an SSO login that minted a proof of the identity it
* logged in with, the error naming its `provider`, names that proof in an
* httpOnly cookie, for verify-proven. 473 A: it carries the options of the
* cookie the flow's `AUTH_<PROVIDER>_MODE` logs in with.
*/
function setAddressProofCookie(res, error, authMode) {
	if (!isDirectusError(error, ErrorCode.AddressOnOtherAccount) || error.extensions.proof === void 0 || error.extensions.provider === void 0) return;
	res.cookie(ADDRESS_PROOF_COOKIE_NAME, digestAddressProof(error.extensions.proof), {
		...authMode === "session" ? SESSION_COOKIE_OPTIONS : REFRESH_COOKIE_OPTIONS,
		maxAge: 300 * 1e3
	});
}
/**
* 452 A: a proof an SSO login minted is spent in the browser that got it.
*
* @throws ProofOfOtherBrowserError when the request's cookie names no such
* proof
*/
function refuseAddressProofOfOtherBrowser(req, proof) {
	const { identity: proofIdentity } = readAddressProof(proof);
	if (proofIdentity === void 0) return;
	if (req.cookies?.[ADDRESS_PROOF_COOKIE_NAME] === digestAddressProof(proof)) return;
	throw new ProofOfOtherBrowserError({ provider: toProviderLabel(proofIdentity.kind) });
}

//#endregion
export { ADDRESS_PROOF_COOKIE_NAME, refuseAddressProofOfOtherBrowser, setAddressProofCookie };