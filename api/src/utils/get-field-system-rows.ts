import type { FieldMeta } from '@directus/types';
import { systemFieldRows } from '@directus/system-data';
import formatTitle from '@directus/format-title';
import { PASSWORD_IDENTITY_KIND } from '../auth/utils/user-identities.js';
import { getAuthProviders } from './get-auth-providers.js';

// Dynamically populate auth providers field
export function getSystemFieldRowsWithAuthProviders(): FieldMeta[] {
	return systemFieldRows.map((systemField) => {
		const isIdentityKind = systemField.collection === 'directus_user_identities'
			&& systemField.field === 'kind';

		if (isIdentityKind) {
			if (!systemField.options) systemField.options = {};

			systemField.options['choices'] = [
				{ text: '$t:password', value: PASSWORD_IDENTITY_KIND },
				// A local provider's identities are of kind `password` (24 B)
				...getAuthProviders()
					.filter(({ driver }) => driver !== 'local')
					.map(({ name }) => ({ text: formatTitle(name), value: name })),
			];
		}

		return systemField;
	});
}
