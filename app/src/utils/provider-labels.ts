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

/** What a button or a list entry of the provider shows */
export function describeProvider(provider: AuthProvider) {
	return {
		name: provider.name,
		label: provider.label || formatTitle(provider.name),
		icon: provider.icon ?? 'account_circle',
	};
}

export function listPasswordProviders(providers: AuthProvider[]): string[] {
	return providers
		.filter(({ protocol }) => protocol === 'password')
		.map(({ name }) => name);
}
