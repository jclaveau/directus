import { InvalidAuthProviderConfigError } from '@directus/errors';
import type { AuthDriver } from './auth/auth.js';
import { describeUnverifiableEmail } from './auth/utils/verified-email.js';
import {
	LDAPAuthDriver,
	PasswordAuthDriver,
	OAuth2AuthDriver,
	OpenIDAuthDriver,
	SAMLAuthDriver,
} from './auth/drivers/index.js';
import { EMAIL_AUTH_PROVIDER } from './constants.js';
import getDatabase from './database/index.js';
import { useLogger } from './logger/index.js';
import type { AuthDriverOptions } from './types/index.js';
import { getConfigFromEnv } from './utils/get-config-from-env.js';
import { getSchema } from './utils/get-schema.js';
import { listAuthProviderNames } from './utils/list-auth-provider-names.js';

const providers: Map<string, AuthDriver> = new Map();

export function getAuthProvider(provider: string): AuthDriver {
	const logger = useLogger();

	if (!providers.has(provider)) {
		logger.error('Auth provider not configured');
		throw new InvalidAuthProviderConfigError({ provider });
	}

	return providers.get(provider)!;
}

export function findAuthProvider(provider: string): AuthDriver | undefined {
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
		// Upstream's password login, renamed `email`
		if (name === 'default') {
			logger.error(
				`${JSON.stringify('AUTH_PROVIDERS')} lists ${JSON.stringify(name)},`
				+ ' which this build does not read: the password login is'
				+ ` ${JSON.stringify(EMAIL_AUTH_PROVIDER)}.`,
			);

			process.exit(1);
		}

		const { driver, ...config } = getConfigFromEnv(`AUTH_${name.toUpperCase()}_`);

		if (!driver) {
			logger.warn(`Missing driver definition for "${name}" auth provider.`);
			return;
		}

		// Upstream's `local` driver, renamed `password`
		if (driver === 'local') {
			logger.error(
				`${JSON.stringify(`AUTH_${name.toUpperCase()}_DRIVER`)} is`
				+ ` ${JSON.stringify(driver)}: the driver is now`
				+ ` ${JSON.stringify('password')}, rename it.`,
			);

			process.exit(1);
		}

		if (name === EMAIL_AUTH_PROVIDER && driver !== 'password') {
			logger.error(
				`${JSON.stringify('AUTH_EMAIL_DRIVER')} is ${JSON.stringify(driver)},`
				+ ' which is not "password": the "email" provider logs in with a'
				+ ' password.',
			);

			process.exit(1);
		}

		const unverifiableEmail = describeUnverifiableEmail(name, {
			driver,
			...config,
		});

		if (unverifiableEmail !== null) {
			logger.error(unverifiableEmail);
			process.exit(1);
		}

		const provider = getProviderInstance(driver, options, { provider: name, ...config });

		if (!provider) {
			logger.warn(`Invalid "${driver}" auth driver.`);
			return;
		}

		providers.set(name, provider);
	});
}

function getProviderInstance(
	driver: string,
	options: AuthDriverOptions,
	config: Record<string, any> = {},
): AuthDriver | undefined {
	switch (driver) {
		case 'password':
			return new PasswordAuthDriver(options, config);

		case 'oauth2':
			return new OAuth2AuthDriver(options, config);

		case 'openid':
			return new OpenIDAuthDriver(options, config);

		case 'ldap':
			return new LDAPAuthDriver(options, config);

		case 'saml':
			return new SAMLAuthDriver(options, config);
	}

	return undefined;
}
