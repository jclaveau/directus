import { expect, test, vi } from 'vitest';
import { getSystemFieldRowsWithAuthProviders } from './get-field-system-rows.js';

vi.mock('./get-auth-providers.js', () => {
	return {
		getAuthProviders: () => {
			return [
				{ name: 'acme', driver: 'oauth2' },
				{ name: 'staff', driver: 'local' },
			];
		},
	};
});

test('the identity kind field offers password then each non-local provider', () => {
	const kindField = getSystemFieldRowsWithAuthProviders().find((field) => {
		return field.collection === 'directus_user_identities'
			&& field.field === 'kind';
	});

	expect(kindField?.options?.['choices']).toEqual([
		{ text: '$t:password', value: 'password' },
		{ text: 'Acme', value: 'acme' },
	]);
});

test('an identity revision conceals auth_data, keeps user_info (point 10 A)', () => {
	const identityFields = getSystemFieldRowsWithAuthProviders().filter((field) => {
		return field.collection === 'directus_user_identities'
			&& ['auth_data', 'user_info'].includes(field.field);
	});

	expect(identityFields.map((field) => [field.field, field.special])).toEqual([
		['auth_data', ['conceal']],
		['user_info', ['cast-json']],
	]);
});
