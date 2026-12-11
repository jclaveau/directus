import { useEnv } from '@directus/env';
import formatTitle from '@directus/format-title';
import { listAuthProviderNames } from '../../utils/list-auth-provider-names.js';

function readProviderVar(providerName: string, varSuffix: string): unknown {
	const processEnv: Record<string, unknown> = useEnv();

	return processEnv[`AUTH_${providerName.toUpperCase()}_${varSuffix}`];
}

/** The names of `AUTH_PROVIDERS` logging in with a password */
export function listPasswordProviderNames(): string[] {
	return listAuthProviderNames().filter((providerName) => {
		return readProviderVar(providerName, 'PROTOCOL') === 'password';
	});
}

/** What a message calls a provider: its `AUTH_<P>_LABEL`, else its name */
export function toProviderLabel(providerName: string): string {
	const providerLabel = readProviderVar(providerName, 'LABEL');

	return typeof providerLabel === 'string' && providerLabel !== ''
		? providerLabel
		: formatTitle(providerName);
}

/** `['google', 'email']` → `Google or a password` */
export function describeProviders(providerNames: string[]): string {
	const passwordProviderNames = listPasswordProviderNames();

	const providerLabels = providerNames.map((providerName) => {
		return passwordProviderNames.includes(providerName)
			? 'a password'
			: toProviderLabel(providerName);
	});

	const lastLabel = providerLabels.pop() ?? '';

	return providerLabels.length > 0
		? `${providerLabels.join(', ')} or ${lastLabel}`
		: lastLabel;
}
