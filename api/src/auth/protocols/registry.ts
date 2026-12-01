import type { AuthProtocolOptions } from '../../types/index.js';
import type { AuthProtocol } from '../auth.js';
import {
	LDAPAuthProtocol,
	OAuth2AuthProtocol,
	OpenIDAuthProtocol,
	PasswordAuthProtocol,
	SAMLAuthProtocol,
} from './index.js';

type AuthProtocolClass = new (
	options: AuthProtocolOptions,
	config: Record<string, any>,
) => AuthProtocol;

/**
 * The protocols an `AUTH_<P>_PROTOCOL` names, by that name: the boot refuses
 * any other (rule 30 A), and `registerAuthProviders` builds each provider off
 * it.
 */
export const AUTH_PROTOCOL_CLASSES = new Map<string, AuthProtocolClass>([
	['password', PasswordAuthProtocol],
	['oauth2', OAuth2AuthProtocol],
	['openid', OpenIDAuthProtocol],
	['ldap', LDAPAuthProtocol],
	['saml', SAMLAuthProtocol],
]);
