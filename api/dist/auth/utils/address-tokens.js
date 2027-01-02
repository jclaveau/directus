import { getSecret } from "../../utils/get-secret.js";
import { verifyJWT } from "../../utils/jwt.js";
import { useEnv } from "@directus/env";
import { ForbiddenError } from "@directus/errors";
import jwt from "jsonwebtoken";

//#region src/auth/utils/address-tokens.ts
const VERIFICATION_SCOPE = "email-verification";
const PROOF_SCOPE = "address-proof";
function signAddressVerification(addressVerification) {
	return jwt.sign({
		...addressVerification,
		scope: VERIFICATION_SCOPE,
		iat: Date.now() / 1e3
	}, getSecret(), {
		expiresIn: useEnv()["EMAIL_VERIFICATION_TOKEN_TTL"],
		issuer: "directus"
	});
}
/** @throws ForbiddenError on a token signed for something else */
function readAddressVerification(token) {
	const { scope, user, address, flow, iat } = verifyJWT(token, getSecret());
	if (scope !== VERIFICATION_SCOPE) throw new ForbiddenError({ reason: "Not an email verification token" });
	return {
		user,
		address,
		flow,
		mailedAt: /* @__PURE__ */ new Date(iat * 1e3)
	};
}
function signAddressProof(addressProof, expiresIn) {
	return jwt.sign({
		...addressProof,
		scope: PROOF_SCOPE
	}, getSecret(), {
		expiresIn,
		issuer: "directus"
	});
}
/** @throws ForbiddenError on a token signed for something else */
function readAddressProof(token) {
	const { scope, address, providers, takeBackTo, canRegister, identity } = verifyJWT(token, getSecret());
	if (scope !== PROOF_SCOPE) throw new ForbiddenError({ reason: "Not an address proof token" });
	return {
		address,
		providers,
		canRegister,
		...takeBackTo !== void 0 && { takeBackTo },
		...identity !== void 0 && { identity }
	};
}

//#endregion
export { readAddressProof, readAddressVerification, signAddressProof, signAddressVerification };