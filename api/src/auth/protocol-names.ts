/**
 * The protocols an `AUTH_<P>_PROTOCOL` names: the boot refuses any other
 * (rule 30 A), and `registerAuthProviders` holds one class per name. Kept free
 * of imports, as validate-env reads it before the protocols' modules load.
 */
export const AUTH_PROTOCOL_NAMES = [
	'password',
	'oauth2',
	'openid',
	'ldap',
	'saml',
] as const;

export type AuthProtocolName = (typeof AUTH_PROTOCOL_NAMES)[number];
