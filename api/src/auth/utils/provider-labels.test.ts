import { expect, test, vi } from 'vitest';
import {
	describeProviders,
	listPasswordProviderNames,
	toProviderLabel,
} from './provider-labels.js';

const mockedEnv = vi.hoisted(() => {
	return {
		current: {} as Record<string, unknown>,
	};
});

vi.mock('@directus/env', () => {
	return {
		useEnv: () => mockedEnv.current,
	};
});

test('listPasswordProviderNames keeps the password protocol alone', () => {
	mockedEnv.current = {
		AUTH_PROVIDERS: ['google', 'email', 'staff'],
		AUTH_GOOGLE_PROTOCOL: 'openid',
		AUTH_EMAIL_PROTOCOL: 'password',
		AUTH_STAFF_PROTOCOL: 'password',
	};

	expect(listPasswordProviderNames()).toStrictEqual(['email', 'staff']);
});

test.each([
	{ env: { AUTH_GOOGLE_LABEL: 'Corp login' }, label: 'Corp login' },
	{ env: { AUTH_GOOGLE_LABEL: '' }, label: 'Google' },
	{ env: { AUTH_GOOGLE_LABEL: true }, label: 'Google' },
	{ env: {}, label: 'Google' },
])('toProviderLabel reads $env as $label', ({ env, label }) => {
	mockedEnv.current = env;

	expect(toProviderLabel('google')).toBe(label);
});

test.each([
	{ providerNames: [], description: '' },
	{ providerNames: ['google'], description: 'Google' },
	{ providerNames: ['email'], description: 'a password' },
	{ providerNames: ['google', 'email'], description: 'Google or a password' },
	{
		providerNames: ['google', 'github', 'email'],
		description: 'Google, GitHub or a password',
	},
])('describeProviders writes $providerNames as "$description"', (
	{ providerNames, description },
) => {
	mockedEnv.current = {
		AUTH_PROVIDERS: ['google', 'github', 'email'],
		AUTH_EMAIL_PROTOCOL: 'password',
	};

	expect(describeProviders(providerNames)).toBe(description);
});

test.each([
	{ providerNames: ['email'], description: 'un mot de passe' },
	{ providerNames: ['google', 'email'], description: 'Google ou un mot de passe' },
	{
		providerNames: ['google', 'github', 'email'],
		description: 'Google, GitHub ou un mot de passe',
	},
])('describeProviders writes $providerNames in fr as "$description"', (
	{ providerNames, description },
) => {
	mockedEnv.current = {
		AUTH_PROVIDERS: ['google', 'github', 'email'],
		AUTH_EMAIL_PROTOCOL: 'password',
	};

	expect(describeProviders(providerNames, 'fr')).toBe(description);
});
