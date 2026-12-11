import { appAccessMinimalPermissions } from '@directus/system-data';
import { expect, test } from 'vitest';

// 106 A: the owner reads the value of their own SSO identities
test('the app reads its own SSO identities', () => {
	expect(appAccessMinimalPermissions).toContainEqual({
		policy: null,
		validation: null,
		presets: null,
		system: true,
		collection: 'directus_user_identities',
		action: 'read',
		permissions: { user: { _eq: '$CURRENT_USER' } },
		fields: [
			'id',
			'user',
			'kind',
			'value',
			'email',
			'date_created',
			'scope',
		],
	});
});

// 103 A: primary_email is computed from the user's emails
test('the app reads its own emails', () => {
	expect(appAccessMinimalPermissions).toContainEqual({
		policy: null,
		validation: null,
		presets: null,
		system: true,
		collection: 'directus_user_emails',
		action: 'read',
		permissions: { user: { _eq: '$CURRENT_USER' } },
		fields: [
			'id',
			'user',
			'address',
			'primary',
			'verified',
			'date_created',
			'identities',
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
			'emails',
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
