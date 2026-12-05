//#region src/auth/utils/verified-email.ts
/**
* Whether a provider's login carries an email it doesn't vouch for while
* REQUIRE_VERIFIED_EMAIL is on, its default. Cognito sends the flag as the
* string "true".
*/
function isEmailUnverified(providerConfig, verifiedFlag) {
	if (providerConfig["requireVerifiedEmail"] === false) return false;
	return !isEmailVouched(verifiedFlag);
}
/**
* Whether a provider's verified flag vouches for its email: the `verified` of
* the email identity it adds.
*/
function isEmailVouched(verifiedFlag) {
	return verifiedFlag === true || verifiedFlag === "true";
}
/**
* The boot refusal of a provider whose protocol can't tell a verified email
* while REQUIRE_VERIFIED_EMAIL is on: oauth2 without EMAIL_VERIFIED_KEY,
* saml and ldap. Null when the provider can tell, or doesn't require it.
* An openid IdP that never sends email_verified still boots: every first
* login is then refused, with a warn line.
*/
function describeUnverifiableEmail(providerName, providerConfig) {
	const { protocol, requireVerifiedEmail, emailVerifiedKey } = providerConfig;
	const protocolTells = protocol === "openid" || protocol === "oauth2" && Boolean(emailVerifiedKey) || ![
		"oauth2",
		"saml",
		"ldap"
	].includes(protocol);
	if (requireVerifiedEmail === false || protocolTells) return null;
	const envPrefix = `AUTH_${providerName.toUpperCase()}_`;
	const requireKey = JSON.stringify(`${envPrefix}REQUIRE_VERIFIED_EMAIL`);
	const disableHint = `set ${requireKey} to false`;
	const fixHint = protocol === "oauth2" ? `set ${JSON.stringify(`${envPrefix}EMAIL_VERIFIED_KEY`)}, or ${disableHint}` : disableHint;
	return `${requireKey} is true${requireVerifiedEmail === void 0 ? " by default" : ""}, but provider ${JSON.stringify(providerName)} (${protocol}) can't tell a verified email: ${fixHint}`;
}

//#endregion
export { describeUnverifiableEmail, isEmailUnverified, isEmailVouched };