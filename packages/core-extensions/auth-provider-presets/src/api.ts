import {
	defineAuthProviderPreset,
	defineBundleApi,
} from '@directus/extensions-sdk/scalabus';

// Choice 166 B: MODE "cookie", the login callback sets the refresh-token cookie
// a front's refresh reads; the Data Studio's login needs MODE="session" set back
export default defineBundleApi([
	defineAuthProviderPreset('google', {
		PROTOCOL: 'openid',
		ISSUER_URL: 'https://accounts.google.com',
		LABEL: 'Google',
		ICON: 'google',
		MODE: 'cookie',
	}),
	// Point 133 A: Discord vouches for the email by its `verified` flag
	defineAuthProviderPreset('discord', {
		PROTOCOL: 'oauth2',
		AUTHORIZE_URL: 'https://discord.com/oauth2/authorize',
		ACCESS_URL: 'https://discord.com/api/oauth2/token',
		PROFILE_URL: 'https://discord.com/api/users/@me',
		SCOPE: 'identify email',
		IDENTIFIER_KEY: 'id',
		EMAIL_KEY: 'email',
		EMAIL_VERIFIED_KEY: 'verified',
		LABEL: 'Discord',
		ICON: 'discord',
		MODE: 'cookie',
	}),
]);
