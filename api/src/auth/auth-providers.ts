import type { AuthProtocol } from './auth.js';

/**
 * The registered providers. Kept out of `auth.ts`, whose password router loads
 * the app: a service reading them from there could not be loaded on its own.
 */
export const authProviders: Map<string, AuthProtocol> = new Map();

/**
 * The name of the provider that logs in with identities of that kind: the
 * first password provider registered for `email`, the SSO provider of that
 * name else, undefined when no provider is registered for it.
 */
export function findProviderNameByKind(identityKind: string): string | undefined {
	for (const [providerName, provider] of authProviders) {
		if (provider.identityKind === identityKind) {
			return providerName;
		}
	}

	return undefined;
}
