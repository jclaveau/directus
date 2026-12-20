import { InvalidAuthProviderConfigError } from '@directus/errors';
import type { AuthProtocol } from './auth/auth.js';
import { authProviders } from './auth/auth-providers.js';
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

export { findProviderNameByKind } from './auth/auth-providers.js';

// Point 50 A: core keeps password, the other protocols are extensions
registerAuthProtocol('password', {
	protocolClass: PasswordAuthProtocol,
	createRouter: (providerName, flowPurpose) => {
		return flowPurpose === 'login'
			? createPasswordAuthRouter(providerName)
			: undefined;
	},
});

export function getAuthProvider(provider: string): AuthProtocol {
	const logger = useLogger();

	if (!authProviders.has(provider)) {
		logger.error('Auth provider not configured');
		throw new InvalidAuthProviderConfigError({ provider });
	}

	return authProviders.get(provider)!;
}

export function findAuthProvider(provider: string): AuthProtocol | undefined {
	return authProviders.get(provider);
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

		if (protocolConfig === undefined) { // bb-unit-only: the boot refuses it first
			throw new Error(
				`Provider ${JSON.stringify(name)} logs in with the protocol`
					+ ` ${JSON.stringify(protocol)}, which no protocol is:`
					+ ' validateAuthProtocolsEnv refuses it first.',
			);
		}

		authProviders.set(
			name,
			new protocolConfig.protocolClass(options, { provider: name, ...config }),
		);
	});
}
