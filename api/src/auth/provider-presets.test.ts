import { expect, test } from 'vitest';
import {
	findAuthProviderPreset,
	listAuthProviderPresetNames,
	registerAuthProviderPreset,
} from './provider-presets.js';

test('lists the presets registered, none once unregistered', () => {
	const unregisterGoogle = registerAuthProviderPreset('google', {
		PROTOCOL: 'openid',
	});

	const unregisterGithub = registerAuthProviderPreset('github', {
		PROTOCOL: 'oauth2',
	});

	expect(listAuthProviderPresetNames()).toEqual(['google', 'github']);
	expect(findAuthProviderPreset('github')).toEqual({ PROTOCOL: 'oauth2' });

	unregisterGoogle();
	unregisterGithub();

	expect(listAuthProviderPresetNames()).toEqual([]);
	expect(findAuthProviderPreset('github')).toBe(undefined);
});

test('refuses a preset name two extensions register', () => {
	const unregisterGoogle = registerAuthProviderPreset('google', {
		PROTOCOL: 'openid',
	});

	expect(() => {
		registerAuthProviderPreset('google', { PROTOCOL: 'oauth2' });
	}).toThrow(new Error('The preset "google" is already registered.'));

	unregisterGoogle();

	expect(findAuthProviderPreset('google')).toBe(undefined);
});
