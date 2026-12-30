import { CORE_ENV_VAR_PREFIXES } from '@directus/constants';
import type { ExtensionEnvVars } from './define-env.js';

const ENV_VAR_PREFIX_REGEX = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_$/;

/**
 * Throws when `prefix` is malformed or is one of core's, or a variable ends
 * in "_", is not named under it, or is required with a default.
 */
export function refuseInvalidExtensionEnvVars(
	{ prefix, vars }: ExtensionEnvVars,
): void {
	if (!ENV_VAR_PREFIX_REGEX.test(prefix)) {
		throw new Error(
			`Env prefix ${JSON.stringify(prefix)} must be upper case words, each`
				+ ' ending in one "_", like "SUBSCRIPTIONS_" or'
				+ ' "SUBSCRIPTIONS_STRIPE_"',
		);
	}

	if (CORE_ENV_VAR_PREFIXES.some((corePrefix) => corePrefix === prefix)) {
		throw new Error(`Env prefix ${JSON.stringify(prefix)} is core's.`);
	}

	for (const [envVarName, envVarDeclaration] of Object.entries(vars)) {
		if (envVarName.endsWith('_')) {
			throw new Error(
				`Env variable ${JSON.stringify(envVarName)} must not end with "_"`,
			);
		}

		if (!envVarName.startsWith(prefix)) {
			throw new Error(
				`Env variable ${JSON.stringify(envVarName)} is not named under its`
					+ ` prefix ${JSON.stringify(prefix)}`,
			);
		}

		if (envVarDeclaration.required === true && 'default' in envVarDeclaration) {
			throw new Error(
				`Env variable ${JSON.stringify(envVarName)} is required, so it must`
					+ ' not have a default',
			);
		}
	}
}
