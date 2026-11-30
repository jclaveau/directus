import { useEnv } from '@directus/env';

interface AuthProvider {
	name: string;
	driver: string;
	icon?: string | undefined;
	label?: string | undefined;
	/** Point 12 A: the register page offers only the providers that register */
	allowPublicRegistration: boolean;
}

export function getAuthProviders({ sessionOnly } = { sessionOnly: false }): AuthProvider[] {
	const env = useEnv();

	let providers = env['AUTH_PROVIDERS'].filter(
		(provider) => provider && env[`AUTH_${provider.toUpperCase()}_DRIVER` as const],
	);

	if (sessionOnly) {
		providers = providers.filter((provider) => {
			const driver = env[`AUTH_${provider.toUpperCase()}_DRIVER` as const] as string;

			// only the following 3 drivers require a mode selection
			if (['oauth2', 'openid', 'saml'].includes(driver)) {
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
		driver: env[`AUTH_${provider.toUpperCase()}_DRIVER` as const] as string,
		icon: env[`AUTH_${provider.toUpperCase()}_ICON` as const],
		allowPublicRegistration: env[
			`AUTH_${provider.toUpperCase()}_ALLOW_PUBLIC_REGISTRATION` as const
		] === true,
	}));
}
