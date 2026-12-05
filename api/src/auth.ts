import { InvalidAuthProviderConfigError } from '@directus/errors';
import type { AuthProtocol } from './auth/auth.js';
import { describeUnverifiableEmail } from './auth/utils/verified-email.js';
import {
	findAuthProtocol,
	registerAuthProtocol,
} from './auth/protocol-registry.js';
import {
	createPasswordAuthRouter,
	PasswordAuthProtocol,
} from './auth/protocols/password.js';
import getDatabase from './database/index.js';
import { useLogger } from './logger/index.js';
import { getConfigFromEnv } from './utils/get-config-from-env.js';
import { getSchema } from './utils/get-schema.js';
import { listAuthProviderNames } from './utils/list-auth-provider-names.js';

// Point 50 A: core keeps password, the other protocols are extensions
registerAuthProtocol('password', {
	protocolClass: PasswordAuthProtocol,
	createRouter: (providerName, flowPurpose) => {
		return flowPurpose === 'login'
			? createPasswordAuthRouter(providerName)
			: undefined;
	},
});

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

		const protocolConfig = findAuthProtocol(protocol);

		if (protocolConfig === undefined) {
			throw new Error(
				`Provider ${JSON.stringify(name)} logs in with the protocol`
					+ ` ${JSON.stringify(protocol)}, which no protocol is:`
					+ ' validateAuthProtocolsEnv refuses it first.',
			);
		}

		providers.set(
			name,
			new protocolConfig.protocolClass(options, { provider: name, ...config }),
		);
	});
}
