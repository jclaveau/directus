import { describe, expect, test } from 'vitest';
import bundleApi from './api.js';

describe('bundle api', () => {
	test('declares the google and discord presets (point 133 A)', () => {
		expect(bundleApi).toEqual({
			format: 'scalabus/1',
			entries: [
				{
					type: 'auth-provider-preset',
					name: 'google',
					config: {
						PROTOCOL: 'openid',
						ISSUER_URL: 'https://accounts.google.com',
						LABEL: 'Google',
						ICON: 'google',
						MODE: 'cookie',
					},
				},
				{
					type: 'auth-provider-preset',
					name: 'discord',
					config: {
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
					},
				},
			],
		});
	});
});
