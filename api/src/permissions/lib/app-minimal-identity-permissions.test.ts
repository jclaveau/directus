import { appAccessMinimalPermissions } from '@directus/system-data';
import { expect, test } from 'vitest';

// Point 30 A: the app reads and filters an SSO identity on `provider_email`
test('the app reads the provider_email of its own SSO identities', () => {
	expect(appAccessMinimalPermissions).toContainEqual({
		policy: null,
		validation: null,
		presets: null,
		system: true,
		collection: 'directus_user_identities',
		action: 'read',
		permissions: {
			_and: [
				{ user: { _eq: '$CURRENT_USER' } },
				{ kind: { _neq: 'password' } },
			],
		},
		fields: [
			'id',
			'user',
			'kind',
			'verified',
			'primary',
			'date_created',
			'provider_email',
			'scope',
		],
	});
});
