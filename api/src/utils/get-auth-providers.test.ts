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
		name: 'when no protocol configured',
		input: {
			AUTH_PROVIDERS: ['directus'],
		},
		output: [],
	},

	{
		name: 'when single provider and protocol are properly configured',
		input: {
			AUTH_PROVIDERS: ['directus'],
			AUTH_DIRECTUS_PROTOCOL: 'openid',
			AUTH_DIRECTUS_LABEL: 'Directus',
			AUTH_DIRECTUS_ICON: 'hare',
		},
		output: [
			{
				name: 'directus',
				protocol: 'openid',
				label: 'Directus',
				icon: 'hare',
			},
		],
	},

	{
		name: 'when AUTH_PROVIDERS is empty, read as unset',
		input: {
			AUTH_PROVIDERS: [],
			AUTH_EMAIL_PROTOCOL: 'password',
		},
		output: [{ name: 'email', protocol: 'password' }],
	},

	{
		name: 'when the names listed carry spaces',
		input: {
			AUTH_PROVIDERS: ['saml', ' email '],
			AUTH_SAML_PROTOCOL: 'saml',
			AUTH_EMAIL_PROTOCOL: 'password',
		},
		output: [
			{ name: 'saml', protocol: 'saml' },
			{ name: 'email', protocol: 'password' },
		],
	},

	{
		name: 'when multiple provider and protocol are properly configured',
		input: {
			AUTH_PROVIDERS: ['directus', 'custom'],
			AUTH_DIRECTUS_PROTOCOL: 'openid',
			AUTH_DIRECTUS_LABEL: 'Directus',
			AUTH_DIRECTUS_ICON: 'hare',
			AUTH_CUSTOM_PROTOCOL: 'openid',
			AUTH_CUSTOM_ICON: 'lock',
		},
		output: [
			{
				name: 'directus',
				protocol: 'openid',
				label: 'Directus',
				icon: 'hare',
			},
			{
				name: 'custom',
				protocol: 'openid',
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
			AUTH_GOOGLE_PROTOCOL: 'openid',
			AUTH_GOOGLE_MODE: 'json',
			AUTH_GITHUB_PROTOCOL: 'oauth2',
			AUTH_OKTA_PROTOCOL: 'saml',
			AUTH_OKTA_MODE: 'session',
			AUTH_LDAP_PROTOCOL: 'ldap',
		});

		expect(getAuthProviders({ sessionOnly: true })).toEqual([
			{ name: 'github', protocol: 'oauth2' },
			{ name: 'okta', protocol: 'saml' },
			{ name: 'ldap', protocol: 'ldap' },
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
					{ name: 'github', protocol: 'oauth2' },
					{ name: 'okta', protocol: 'openid' },
					{ name: 'corp', protocol: 'saml' },
				],
				true,
			),
		).toStrictEqual([
			{ name: 'github', protocol: 'oauth2', allowPublicRegistration: true },
			{ name: 'okta', protocol: 'openid', allowPublicRegistration: false },
			{ name: 'corp', protocol: 'saml', allowPublicRegistration: true },
		]);
	});

	test('names no register open when public_registration is off (32 B)', () => {
		vi.mocked(useEnv, { partial: true }).mockReturnValue({
			AUTH_GITHUB_ALLOW_PUBLIC_REGISTRATION: true,
		});

		expect(
			addPublicRegistration(
				[
					{ name: 'github', protocol: 'oauth2' },
					{ name: 'corp', protocol: 'saml' },
				],
				false,
			),
		).toStrictEqual([
			{ name: 'github', protocol: 'oauth2', allowPublicRegistration: false },
			{ name: 'corp', protocol: 'saml', allowPublicRegistration: false },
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
