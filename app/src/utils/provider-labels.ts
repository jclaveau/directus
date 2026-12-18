import type { AuthProvider } from '@/types/login';
import formatTitle from '@directus/format-title';

/** The label the login page gives the provider */
export function toProviderLabel(
	providers: AuthProvider[],
	providerName: string,
): string {
	const namedProvider = providers.find(({ name }) => name === providerName);

	return namedProvider?.label || formatTitle(providerName);
}

export function listPasswordProviders(providers: AuthProvider[]): string[] {
	return providers
		.filter(({ protocol }) => protocol === 'password')
		.map(({ name }) => name);
}
