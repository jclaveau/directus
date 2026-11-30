import { useEnv } from '@directus/env';
import { toArray } from '@directus/utils';

/** The `AUTH_PROVIDERS` default: the password login alone. */
const UNSET_AUTH_PROVIDER_NAMES = ['email'];

/**
 * The provider names `AUTH_PROVIDERS` lists, each trimmed: `"saml, email"`
 * lists `email`, as the registration of the providers reads it. A list naming
 * none reads as unset: an older `.env` holding `AUTH_PROVIDERS=""` keeps its
 * password login.
 */
export function listAuthProviderNames(): string[] {
	const providerNames = toArray<unknown>(useEnv()['AUTH_PROVIDERS'] ?? [])
		.map((providerName) => String(providerName).trim())
		.filter((providerName) => providerName !== '');

	return providerNames.length > 0
		? providerNames
		: [...UNSET_AUTH_PROVIDER_NAMES];
}
