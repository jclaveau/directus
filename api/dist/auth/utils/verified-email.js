//#region src/auth/utils/verified-email.ts
/**
* Whether a provider's verified flag vouches for its email. Cognito sends
* the string "true".
*/
function isEmailVouched(verifiedFlag) {
	return verifiedFlag === true || verifiedFlag === "true";
}
/**
* 227 A: whether a provider's login can vouch for the address it sends: an
* openid by its email_verified claim, an oauth2 by its EMAIL_VERIFIED_KEY
* claim or its EMAILS_URL flag. A saml, an ldap or an oauth2 with neither
* never vouches one.
*/
function canVouchEmail(protocol, { emailVerifiedKey, emailsUrl }) {
	return protocol === "openid" || protocol === "oauth2" && Boolean(emailVerifiedKey || emailsUrl);
}
/**
* The boot refusal of a provider whose protocol can't tell a verified email
* while REQUIRE_VERIFIED_EMAIL is on: oauth2 without EMAIL_VERIFIED_KEY nor
* EMAILS_URL, saml and ldap. Null when the provider can tell, or doesn't
* require it.
* An openid IdP that never sends email_verified still boots: every first
* login is then refused, with a warn line.
*/
function describeUnverifiableEmail(providerName, providerConfig) {
	const { protocol, requireVerifiedEmail, emailVerifiedKey, emailsUrl } = providerConfig;
	const protocolTells = canVouchEmail(protocol, {
		emailVerifiedKey,
		emailsUrl
	}) || ![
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
export { canVouchEmail, describeUnverifiableEmail, isEmailVouched };