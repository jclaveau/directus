import type { FieldMeta } from '@directus/types';
import { systemFieldRows } from '@directus/system-data';
import formatTitle from '@directus/format-title';
import { getAuthProviders } from './get-auth-providers.js';

// Dynamically populate auth providers field
export function getSystemFieldRowsWithAuthProviders(): FieldMeta[] {
	return systemFieldRows.map((systemField) => {
		const isIdentityKind = systemField.collection === 'directus_user_identities'
			&& systemField.field === 'kind';

		if (isIdentityKind) {
			if (!systemField.options) systemField.options = {};

			// 168 A: a password provider leaves no identity
			systemField.options['choices'] = getAuthProviders()
				.filter(({ protocol }) => protocol !== 'password')
				.map(({ name }) => ({ text: formatTitle(name), value: name }));
		}

		return systemField;
	});
}
