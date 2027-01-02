import { useEnv } from '@directus/env';
import { listAuthProviderNames } from './list-auth-provider-names.js';

interface AuthProvider {
	name: string;
	protocol: string;
	icon?: string | undefined;
	label?: string | undefined;
}

interface RegisteringAuthProvider extends AuthProvider {
	/** Point 12 A: the register page offers only the providers that register */
	allowPublicRegistration: boolean;
}

/**
 * Point 32 B: `public_registration` opens registration, a provider's
 * `AUTH_<P>_ALLOW_PUBLIC_REGISTRATION=false` closes it for that provider only,
 * and `true` never opens what the setting closed.
 */
export function isPublicRegistrationOpen(
	publicRegistrationSetting: unknown,
	providerFlag: unknown,
): boolean {
	return publicRegistrationSetting == true && providerFlag !== false;
}

/**
 * Point 11 A: each provider names whether the API would start its register,
 * so the app offers the register button exactly when the API allows it.
 */
export function addPublicRegistration(
	authProviders: AuthProvider[],
	publicRegistrationSetting: unknown,
): RegisteringAuthProvider[] {
	const env = useEnv();

	return authProviders.map((authProvider) => {
		const providerFlag = env[
			`AUTH_${authProvider.name.toUpperCase()}_ALLOW_PUBLIC_REGISTRATION` as const
		];

		return {
			...authProvider,
			allowPublicRegistration: isPublicRegistrationOpen(
				publicRegistrationSetting,
				providerFlag,
			),
		};
	});
}

export function getAuthProviders({ sessionOnly } = { sessionOnly: false }): AuthProvider[] {
	const env = useEnv();

	let providers = listAuthProviderNames().filter(
		(provider) => env[`AUTH_${provider.toUpperCase()}_PROTOCOL` as const],
	);

	if (sessionOnly) {
		providers = providers.filter((provider) => {
			const protocolName = env[
				`AUTH_${provider.toUpperCase()}_PROTOCOL` as const
			] as string;

			// only the following 3 protocols require a mode selection
			if (['oauth2', 'openid', 'saml'].includes(protocolName)) {
				const authModeEnvVarName = `AUTH_${provider.toUpperCase()}_MODE` as const;
				const mode = env[authModeEnvVarName];
				// if mode is not defined it defaults to session
				return !mode || mode === 'session';
			}

			return true;
		});
	}

	return providers.map((provider) => ({
		name: provider,
		label: env[`AUTH_${provider.toUpperCase()}_LABEL` as const],
		protocol: env[`AUTH_${provider.toUpperCase()}_PROTOCOL` as const] as string,
		icon: env[`AUTH_${provider.toUpperCase()}_ICON` as const],
	}));
}
