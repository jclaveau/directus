import { useEnv } from '@directus/env';
import { expect, test, vi } from 'vitest';
import { listAuthProviderNames } from './list-auth-provider-names.js';

vi.mock('@directus/env');

test('trims each name AUTH_PROVIDERS lists', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		AUTH_PROVIDERS: ['saml', ' email', ' github '],
	});

	expect(listAuthProviderNames()).toStrictEqual(['saml', 'email', 'github']);
});

test('drops a name left blank between two commas', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		AUTH_PROVIDERS: ['saml', ' ', 'email'],
	});

	expect(listAuthProviderNames()).toStrictEqual(['saml', 'email']);
});

test('reads a list still in its raw comma-separated form', () => {
	vi.mocked(useEnv, { partial: true }).mockReturnValue({
		AUTH_PROVIDERS: 'saml, email',
	});

	expect(listAuthProviderNames()).toStrictEqual(['saml', 'email']);
});
