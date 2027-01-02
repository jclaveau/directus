import { listAuthProviderNames } from "./list-auth-provider-names.js";
import { useEnv } from "@directus/env";

//#region src/utils/get-auth-providers.ts
/**
* Point 32 B: `public_registration` opens registration, a provider's
* `AUTH_<P>_ALLOW_PUBLIC_REGISTRATION=false` closes it for that provider only,
* and `true` never opens what the setting closed.
*/
function isPublicRegistrationOpen(publicRegistrationSetting, providerFlag) {
	return publicRegistrationSetting == true && providerFlag !== false;
}
/**
* Point 11 A: each provider names whether the API would start its register,
* so the app offers the register button exactly when the API allows it.
*/
function addPublicRegistration(authProviders, publicRegistrationSetting) {
	const env = useEnv();
	return authProviders.map((authProvider) => {
		const providerFlag = env[`AUTH_${authProvider.name.toUpperCase()}_ALLOW_PUBLIC_REGISTRATION`];
		return {
			...authProvider,
			allowPublicRegistration: isPublicRegistrationOpen(publicRegistrationSetting, providerFlag)
		};
	});
}
function getAuthProviders({ sessionOnly } = { sessionOnly: false }) {
	const env = useEnv();
	let providers = listAuthProviderNames().filter((provider) => env[`AUTH_${provider.toUpperCase()}_PROTOCOL`]);
	if (sessionOnly) providers = providers.filter((provider) => {
		const protocolName = env[`AUTH_${provider.toUpperCase()}_PROTOCOL`];
		if ([
			"oauth2",
			"openid",
			"saml"
		].includes(protocolName)) {
			const mode = env[`AUTH_${provider.toUpperCase()}_MODE`];
			return !mode || mode === "session";
		}
		return true;
	});
	return providers.map((provider) => ({
		name: provider,
		label: env[`AUTH_${provider.toUpperCase()}_LABEL`],
		protocol: env[`AUTH_${provider.toUpperCase()}_PROTOCOL`],
		icon: env[`AUTH_${provider.toUpperCase()}_ICON`]
	}));
}

//#endregion
export { addPublicRegistration, getAuthProviders, isPublicRegistrationOpen };