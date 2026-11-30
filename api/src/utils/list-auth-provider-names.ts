import { useEnv } from '@directus/env';
import { toArray } from '@directus/utils';

/**
 * The provider names `AUTH_PROVIDERS` lists, each trimmed: `"saml, email"`
 * lists `email`, as the registration of the providers reads it.
 */
export function listAuthProviderNames(): string[] {
	return toArray<unknown>(useEnv()['AUTH_PROVIDERS'] ?? [])
		.map((providerName) => String(providerName).trim())
		.filter((providerName) => providerName !== '');
}
