import { useEnv } from '@directus/env';
import { afterEach, expect, test, vi } from 'vitest';
import { isUrlAllowedOrUserPage, toUserPageUrl } from './user-page-url.js';

vi.mock('@directus/env', () => ({ useEnv: vi.fn() }));

afterEach(() => {
	vi.restoreAllMocks();
});

test('a page var that is set is the page url', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		PUBLIC_URL: 'http://localhost:8055',
		USER_RESET_PASSWORD_URL: 'https://front.example.com/reset-password',
	});

	expect(toUserPageUrl('USER_RESET_PASSWORD_URL')
		.toString()).toBe('https://front.example.com/reset-password');
});

test('a page var left unset is the admin page under the switch', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		PUBLIC_URL: 'http://localhost:8055',
		USER_URLS_FALL_BACK_TO_ADMIN: true,
	});

	expect(toUserPageUrl('USER_RESET_PASSWORD_URL')
		.toString()).toBe('http://localhost:8055/admin/reset-password');
});

test('a user\'s page goes on with the user\'s id under the switch', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		PUBLIC_URL: 'http://localhost:8055',
		USER_URLS_FALL_BACK_TO_ADMIN: true,
	});

	expect(toUserPageUrl('USER_ACCOUNT_URL', 'ada').toString())
		.toBe('http://localhost:8055/admin/users/ada');
});

test('a page var left unset without the switch is refused', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		PUBLIC_URL: 'http://localhost:8055',
		USER_URLS_FALL_BACK_TO_ADMIN: false,
	});

	expect(() => toUserPageUrl('USER_LOGIN_URL'))
		.toThrow(new Error(
			'USER_LOGIN_URL is required, or USER_URLS_FALL_BACK_TO_ADMIN: true',
		));
});

test('the page var\'s own url is allowed off the allow list', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		USER_ACCEPT_INVITE_URL: 'https://front.example.com/accept-invite',
	});

	expect(isUrlAllowedOrUserPage(
		'https://front.example.com/accept-invite',
		['https://app.example.com/invite'],
		'USER_ACCEPT_INVITE_URL',
	)).toBe(true);
});

test('a url on the allow list is allowed', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		USER_ACCEPT_INVITE_URL: 'https://front.example.com/accept-invite',
	});

	expect(isUrlAllowedOrUserPage(
		'https://app.example.com/invite',
		['https://app.example.com/invite'],
		'USER_ACCEPT_INVITE_URL',
	)).toBe(true);
});

test('a url neither listed nor the page var\'s is refused', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		USER_ACCEPT_INVITE_URL: 'https://front.example.com/accept-invite',
	});

	expect(isUrlAllowedOrUserPage(
		'https://evil.example.com/accept-invite',
		['https://app.example.com/invite'],
		'USER_ACCEPT_INVITE_URL',
	)).toBe(false);
});

test('a page var left unset allows no url of its own', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		USER_URLS_FALL_BACK_TO_ADMIN: true,
	});

	expect(isUrlAllowedOrUserPage(
		'https://front.example.com/accept-invite',
		[],
		'USER_ACCEPT_INVITE_URL',
	)).toBe(false);
});
