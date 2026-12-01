import { InvalidAuthProviderConfigError } from '@directus/errors';
import type { AuthProtocol } from './auth/auth.js';
import { describeUnverifiableEmail } from './auth/utils/verified-email.js';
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

		if (!protocol) {
			logger.warn(`Missing protocol definition for "${name}" auth provider.`);
			return;
		}

		const unverifiableEmail = describeUnverifiableEmail(name, {
			protocol,
			...config,
		});

		if (unverifiableEmail !== null) {
			logger.error(unverifiableEmail);
			process.exit(1);
		}

		const provider = getProviderInstance(
			protocol,
			options,
			{ provider: name, ...config },
		);

		if (!provider) {
			logger.warn(`Invalid "${protocol}" auth protocol.`);
			return;
		}

		providers.set(name, provider);
	});
}

function getProviderInstance(
	protocol: string,
	options: AuthProtocolOptions,
	config: Record<string, any> = {},
): AuthProtocol | undefined {
	switch (protocol) {
		case 'password':
			return new PasswordAuthProtocol(options, config);

		case 'oauth2':
			return new OAuth2AuthProtocol(options, config);

		case 'openid':
			return new OpenIDAuthProtocol(options, config);

		case 'ldap':
			return new LDAPAuthProtocol(options, config);

		case 'saml':
			return new SAMLAuthProtocol(options, config);
	}

	return undefined;
}
