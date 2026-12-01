import { InvalidAuthProviderConfigError } from '@directus/errors';
import type { AuthProtocol } from './auth/auth.js';
import { describeUnverifiableEmail } from './auth/utils/verified-email.js';
import { type AuthProtocolName } from './auth/protocol-names.js';
import {
	LDAPAuthProtocol,
	PasswordAuthProtocol,
	OAuth2AuthProtocol,
	OpenIDAuthProtocol,
	SAMLAuthProtocol,
} from './auth/protocols/index.js';
import getDatabase from './database/index.js';
import { useLogger } from './logger/index.js';
import type { AuthProtocolOptions } from './types/index.js';
import { getConfigFromEnv } from './utils/get-config-from-env.js';
import { getSchema } from './utils/get-schema.js';
import { listAuthProviderNames } from './utils/list-auth-provider-names.js';

const providers: Map<string, AuthProtocol> = new Map();

export function getAuthProvider(provider: string): AuthProtocol {
	const logger = useLogger();

	if (!providers.has(provider)) {
		logger.error('Auth provider not configured');
		throw new InvalidAuthProviderConfigError({ provider });
	}

	return providers.get(provider)!;
}

export function findAuthProvider(provider: string): AuthProtocol | undefined {
	return providers.get(provider);
}

/**
 * The name of the provider that logs in with identities of that kind: the
 * first password provider registered for `email`, the SSO provider of that
 * name else, undefined when no provider is registered for it.
 */
export function findProviderNameByKind(identityKind: string): string | undefined {
	for (const [providerName, provider] of providers) {
		if (provider.identityKind === identityKind) {
			return providerName;
		}
	}

	return undefined;
}

export async function registerAuthProviders(): Promise<void> {
	const logger = useLogger();
	const options = { knex: getDatabase(), schema: await getSchema() };

	// Register configured providers
	listAuthProviderNames().forEach((name) => {
		const { protocol, ...config } = getConfigFromEnv(`AUTH_${name.toUpperCase()}_`);

		const unverifiableEmail = describeUnverifiableEmail(name, {
			protocol,
			...config,
		});

		if (unverifiableEmail !== null) {
			logger.error(unverifiableEmail);
			process.exit(1);
		}

		// validateAuthProvidersEnv refused any other protocol at boot
		const ProtocolClass = AUTH_PROTOCOL_CLASSES[protocol as AuthProtocolName];

		providers.set(
			name,
			new ProtocolClass(options, { provider: name, ...config }),
		);
	});
}

/** One class per name of AUTH_PROTOCOL_NAMES, the type checking none is left */
const AUTH_PROTOCOL_CLASSES: Record<
	AuthProtocolName,
	new (options: AuthProtocolOptions, config: Record<string, any>) => AuthProtocol
> = {
	password: PasswordAuthProtocol,
	oauth2: OAuth2AuthProtocol,
	openid: OpenIDAuthProtocol,
	ldap: LDAPAuthProtocol,
	saml: SAMLAuthProtocol,
};
