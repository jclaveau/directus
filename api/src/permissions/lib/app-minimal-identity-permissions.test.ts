import { appAccessMinimalPermissions } from '@directus/system-data';
import { expect, test } from 'vitest';

// Point 30 A: the app reads and filters an SSO identity on `email`
// 106 A: the owner reads the value of their own SSO identities too
test('the app reads the email and value of its own SSO identities', () => {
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
				{ kind: { _neq: 'email' } },
			],
		},
		fields: [
			'id',
			'user',
			'kind',
			'value',
			'verified',
			'primary',
			'date_created',
			'email',
			'scope',
		],
	});
});

// 103 A: primary_email is computed from the email of the user's identities
test('the app reads the email of its own email identities', () => {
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
				{ kind: { _eq: 'email' } },
			],
		},
		fields: [
			'id',
			'user',
			'kind',
			'value',
			'email',
			'verified',
			'primary',
			'date_created',
		],
	});
});

// 103 A: the user reads its own computed primary_email and primary_identifier
test('the app reads its own primary_email and primary_identifier', () => {
	expect(appAccessMinimalPermissions).toContainEqual({
		policy: null,
		validation: null,
		presets: null,
		system: true,
		collection: 'directus_users',
		action: 'read',
		permissions: { id: { _eq: '$CURRENT_USER' } },
		fields: [
			'id',
			'first_name',
			'last_name',
			'last_page',
			'identities',
			'primary_email',
			'primary_identifier',
			'password',
			'location',
			'title',
			'description',
			'tags',
			'preferences_divider',
			'avatar',
			'language',
			'appearance',
			'theme_light',
			'theme_dark',
			'tfa_secret',
			'status',
			'role',
		],
	});
});
