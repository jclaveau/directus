import { describe, expect, test, vi } from 'vitest';
import { toCallbackUrl, toFlowCookieName } from './sso-purpose.js';

const mockedEnv = vi.hoisted(() => {
	return { PUBLIC_URL: 'https://cms.example.com/admin-api' };
});

vi.mock('@directus/env', () => {
	return { useEnv: () => mockedEnv };
});

describe('toCallbackUrl', () => {
	test('a login comes back to the login callback', () => {
		expect(toCallbackUrl('github', 'login')).toBe(
			'https://cms.example.com/admin-api/auth/login/github/callback',
		);
	});

	test('a link comes back to the identities callback', () => {
		expect(toCallbackUrl('github', 'link')).toBe(
			'https://cms.example.com/admin-api/users/me/identities/github/callback',
		);
	});

	test('a register comes back to the register callback', () => {
		expect(toCallbackUrl('github', 'register')).toBe(
			'https://cms.example.com/admin-api/users/register/github/callback',
		);
	});
});

describe('toFlowCookieName', () => {
	test('a login names its purpose too (point 24 A)', () => {
		expect(toFlowCookieName('oauth2', 'github', 'login'))
			.toBe('oauth2.github.login');
	});

	test('a link gets its own cookie', () => {
		expect(toFlowCookieName('oauth2', 'github', 'link'))
			.toBe('oauth2.github.link');
	});

	test('a register gets its own cookie', () => {
		expect(toFlowCookieName('openid', 'google', 'register'))
			.toBe('openid.google.register');
	});
});
