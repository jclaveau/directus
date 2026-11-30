import { useEnv } from '@directus/env';
import { describe, expect, test, vi } from 'vitest';
import {
	addPublicRegistration,
	getAuthProviders,
	isPublicRegistrationOpen,
} from './get-auth-providers.js';

vi.mock('@directus/env');

const scenarios = [
	{
		name: 'when no providers configured',
		input: { AUTH_PROVIDERS: [] },
		output: [],
	},
	{
		name: 'when no driver configured',
		input: {
			AUTH_PROVIDERS: ['directus'],
		},
		output: [],
	},

	{
		name: 'when single provider and driver are properly configured',
		input: {
			AUTH_PROVIDERS: ['directus'],
			AUTH_DIRECTUS_DRIVER: 'openid',
			AUTH_DIRECTUS_LABEL: 'Directus',
			AUTH_DIRECTUS_ICON: 'hare',
		},
		output: [
			{
				name: 'directus',
				driver: 'openid',
				label: 'Directus',
				icon: 'hare',
			},
		],
	},

	{
		name: 'when AUTH_PROVIDERS is empty, read as unset',
		input: {
			AUTH_PROVIDERS: [],
			AUTH_EMAIL_DRIVER: 'password',
		},
		output: [{ name: 'email', driver: 'password' }],
	},

	{
		name: 'when the names listed carry spaces',
		input: {
			AUTH_PROVIDERS: ['saml', ' email '],
			AUTH_SAML_DRIVER: 'saml',
			AUTH_EMAIL_DRIVER: 'password',
		},
		output: [
			{ name: 'saml', driver: 'saml' },
			{ name: 'email', driver: 'password' },
		],
	},

	{
		name: 'when multiple provider and driver are properly configured',
		input: {
			AUTH_PROVIDERS: ['directus', 'custom'],
			AUTH_DIRECTUS_DRIVER: 'openid',
			AUTH_DIRECTUS_LABEL: 'Directus',
			AUTH_DIRECTUS_ICON: 'hare',
			AUTH_CUSTOM_DRIVER: 'openid',
			AUTH_CUSTOM_ICON: 'lock',
		},
		output: [
			{
				name: 'directus',
				driver: 'openid',
				label: 'Directus',
				icon: 'hare',
			},
			{
				name: 'custom',
				driver: 'openid',
				icon: 'lock',
			},
		],
	},
];

describe('get auth providers', () => {
	for (const scenario of scenarios) {
		test(scenario.name, () => {
			vi.mocked(useEnv, { partial: true }).mockReturnValue(scenario.input);

			expect(getAuthProviders()).toEqual(scenario.output);
		});
	}

	test('keeps the session providers only when asked', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_PROVIDERS: ['google', 'github', 'okta', 'ldap'],
			AUTH_GOOGLE_DRIVER: 'openid',
			AUTH_GOOGLE_MODE: 'json',
			AUTH_GITHUB_DRIVER: 'oauth2',
			AUTH_OKTA_DRIVER: 'saml',
			AUTH_OKTA_MODE: 'session',
			AUTH_LDAP_DRIVER: 'ldap',
		});

		expect(getAuthProviders({ sessionOnly: true })).toEqual([
			{ name: 'github', driver: 'oauth2' },
			{ name: 'okta', driver: 'saml' },
			{ name: 'ldap', driver: 'ldap' },
		]);
	});

	test('names whether the API starts each register (11 A, 32 B)', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_GITHUB_ALLOW_PUBLIC_REGISTRATION: true,
			AUTH_OKTA_ALLOW_PUBLIC_REGISTRATION: false,
		});

		expect(
			addPublicRegistration(
				[
					{ name: 'github', driver: 'oauth2' },
					{ name: 'okta', driver: 'openid' },
					{ name: 'corp', driver: 'saml' },
				],
				true,
			),
		).toStrictEqual([
			{ name: 'github', driver: 'oauth2', allowPublicRegistration: true },
			{ name: 'okta', driver: 'openid', allowPublicRegistration: false },
			{ name: 'corp', driver: 'saml', allowPublicRegistration: true },
		]);
	});

	test('names no register open when public_registration is off (32 B)', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_GITHUB_ALLOW_PUBLIC_REGISTRATION: true,
		});

		expect(
			addPublicRegistration(
				[
					{ name: 'github', driver: 'oauth2' },
					{ name: 'corp', driver: 'saml' },
				],
				false,
			),
		).toStrictEqual([
			{ name: 'github', driver: 'oauth2', allowPublicRegistration: false },
			{ name: 'corp', driver: 'saml', allowPublicRegistration: false },
		]);
	});

	test.each([
		{
			publicRegistrationSetting: true,
			providerFlag: undefined,
			registrationOpen: true,
		},
		{
			publicRegistrationSetting: true,
			providerFlag: true,
			registrationOpen: true,
		},
		{
			publicRegistrationSetting: true,
			providerFlag: false,
			registrationOpen: false,
		},
		{
			publicRegistrationSetting: false,
			providerFlag: true,
			registrationOpen: false,
		},
		{
			publicRegistrationSetting: null,
			providerFlag: undefined,
			registrationOpen: false,
		},
	])(
		'opens a register on $publicRegistrationSetting and $providerFlag',
		({ publicRegistrationSetting, providerFlag, registrationOpen }) => {
			expect(
				isPublicRegistrationOpen(publicRegistrationSetting, providerFlag),
			).toBe(registrationOpen);
		},
	);
});
