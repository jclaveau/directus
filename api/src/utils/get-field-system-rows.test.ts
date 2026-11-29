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
