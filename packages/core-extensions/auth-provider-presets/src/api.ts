import {
	defineAuthProviderPreset,
	defineBundleApi,
} from '@directus/extensions-sdk/scalabus';

export default defineBundleApi([
	defineAuthProviderPreset('google', {
		PROTOCOL: 'openid',
		ISSUER_URL: 'https://accounts.google.com',
		LABEL: 'Google',
		ICON: 'google',
	}),
]);
