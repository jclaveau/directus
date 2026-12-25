import { expect, test, vi } from 'vitest';
import {
	AccountLoginRequiredError,
	AddressNotProvidedError,
	AddressNotVouchedError,
	AddressOnOtherAccountError,
	ProofOfOtherBrowserError,
} from './address-errors.js';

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

test.each([
	{
		title: 'every other provider and a password',
		env: {
			AUTH_PROVIDERS: ['github', 'google', 'ldap', 'email'],
			AUTH_EMAIL_PROTOCOL: 'password',
		},
		publicRegistration: true,
		message: 'GitHub doesn\'t vouch for "ann@example.com". Sign in with an'
			+ ' external provider that verified your email (Google, LDAP) or with a'
			+ ' password, please.',
	},
	{
		title: 'no password while public registration is closed',
		env: {
			AUTH_PROVIDERS: ['github', 'google', 'email'],
			AUTH_EMAIL_PROTOCOL: 'password',
		},
		publicRegistration: false,
		message: 'GitHub doesn\'t vouch for "ann@example.com". Sign in with an'
			+ ' external provider that verified your email (Google), please.',
	},
	{
		title: 'no password without a password provider',
		env: {
			AUTH_PROVIDERS: ['github', 'google'],
		},
		publicRegistration: true,
		message: 'GitHub doesn\'t vouch for "ann@example.com". Sign in with an'
			+ ' external provider that verified your email (Google), please.',
	},
	{
		title: 'no name without another provider',
		env: {
			AUTH_PROVIDERS: ['github'],
		},
		publicRegistration: false,
		message: 'GitHub doesn\'t vouch for "ann@example.com". Sign in with an'
			+ ' external provider that verified your email, please.',
	},
])('AddressNotVouchedError offers $title', (
	{ env, publicRegistration, message },
) => {
	mockedEnv.current = env;

	expect(new AddressNotVouchedError({
		provider: 'github',
		address: 'ann@example.com',
		publicRegistration,
	})).toMatchObject({
		code: 'ADDRESS_NOT_VOUCHED',
		status: 403,
		message,
		extensions: {
			provider: 'github',
			address: 'ann@example.com',
			publicRegistration,
		},
	});
});

test('AddressNotProvidedError names the provider by its label', () => {
	mockedEnv.current = { AUTH_GITHUB_LABEL: 'Forge' };

	expect(new AddressNotProvidedError({ provider: 'github' })).toMatchObject({
		code: 'ADDRESS_NOT_PROVIDED',
		status: 403,
		message: 'Forge sent no email address. Add one in Forge and verify it, then'
			+ ' sign in again.',
		extensions: { provider: 'github' },
	});
});

test.each([
	{
		title: 'names the providers of the account',
		extensions: {
			address: 'ann@example.com',
			providers: ['google', 'email'],
		},
		message: 'Another account uses "ann@example.com". Log in to it with Google'
			+ ' or a password.',
	},
	{
		title: 'names no provider when the account has none',
		extensions: { address: 'ann@example.com', providers: [] },
		message: 'Another account uses "ann@example.com".',
	},
	{
		title: 'offers to add the provider there or a new account',
		extensions: {
			address: 'ann@example.com',
			providers: ['email'],
			proof: 'proof-token',
			provider: 'github',
			canRegister: true,
		},
		message: '"ann@example.com" is on another account. Log in to it to add GitHub'
			+ ' there, or open a new account.',
	},
	{
		title: 'offers to add the provider there alone',
		extensions: {
			address: 'ann@example.com',
			providers: ['email'],
			proof: 'proof-token',
			provider: 'github',
			canRegister: false,
		},
		message: '"ann@example.com" is on another account. Log in to it to add GitHub'
			+ ' there.',
	},
	{
		title: 'offers a login alone to a mailbox proof',
		extensions: {
			address: 'ann@example.com',
			providers: ['email'],
			proof: 'proof-token',
			canRegister: false,
		},
		message: '"ann@example.com" is on another account. Log in to it.',
	},
	{
		title: 'explains a refused reset, with a new account',
		extensions: {
			address: 'ann@example.com',
			providers: ['google'],
			proof: 'proof-token',
			canRegister: true,
			resetRefused: true,
		},
		message: 'This account also opens with Google. Log in with it to confirm the'
			+ ' account is yours, or open a new account with "ann@example.com".',
	},
	{
		title: 'explains a refused reset, without a new account',
		extensions: {
			address: 'ann@example.com',
			providers: ['google'],
			proof: 'proof-token',
			canRegister: false,
			resetRefused: true,
		},
		message: 'This account also opens with Google. Log in with it to confirm the'
			+ ' account is yours.',
	},
])('AddressOnOtherAccountError $title', ({ extensions, message }) => {
	mockedEnv.current = {
		AUTH_PROVIDERS: ['github', 'google', 'email'],
		AUTH_EMAIL_PROTOCOL: 'password',
	};

	expect(new AddressOnOtherAccountError(extensions)).toMatchObject({
		code: 'ADDRESS_ON_OTHER_ACCOUNT',
		status: 409,
		message,
		extensions,
	});
});

test.each([
	{
		providers: ['google', 'email'],
		message: 'Log in to the account first, with Google or a password.',
	},
	{
		providers: [],
		message: 'Log in to the account first.',
	},
])('AccountLoginRequiredError names $providers', ({ providers, message }) => {
	mockedEnv.current = { AUTH_EMAIL_PROTOCOL: 'password' };

	expect(new AccountLoginRequiredError({ providers })).toMatchObject({
		code: 'ACCOUNT_LOGIN_REQUIRED',
		status: 403,
		message,
		extensions: { providers },
	});
});

// 474 A: its own code, the provider label for the front to word it
test('ProofOfOtherBrowserError names the provider to sign in with again', () => {
	expect(new ProofOfOtherBrowserError({ provider: 'Mock OpenID' }))
		.toMatchObject({
			code: 'PROOF_OF_OTHER_BROWSER',
			status: 403,
			message: 'This proof was opened in another browser. Sign in with'
				+ ' Mock OpenID again from this one.',
			extensions: { provider: 'Mock OpenID' },
		});
});
