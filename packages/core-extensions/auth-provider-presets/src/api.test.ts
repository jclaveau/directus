import { describe, expect, test } from 'vitest';
import bundleApi from './api.js';

describe('bundle api', () => {
	test('declares the google preset', () => {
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
					},
				},
			],
		});
	});
});
