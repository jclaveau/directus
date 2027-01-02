import type { Filter, Permission } from '@directus/types';
import { EMAILS_COLLECTION } from '../auth/utils/stored-user-emails.js';

const USERS_COLLECTION = 'directus_users';

/** The o2m alias of directus_users holding its addresses */
export const EMAILS_ALIAS_FIELD = 'emails';

/**
 * 113 A: the filter a users search adds to match their addresses,
 * only in the rows `permissions` lets the reader read the address of; null
 * when the collection holds no addresses or the reader may read none.
 */
export function userAddressSearchFilter(
	collection: string,
	searchText: string,
	permissions: Permission[],
): Filter | null {
	if (collection !== USERS_COLLECTION) {
		return null;
	}

	const addressCondition = { address: { _icontains: searchText } };

	if (permissions.length === 0) {
		return { [EMAILS_ALIAS_FIELD]: { _some: addressCondition } };
	}

	const addressRules = permissions
		.filter((permission) => {
			return permission.collection === EMAILS_COLLECTION
				&& grantsField(permission.fields, 'address');
		})
		.map((permission) => permission.permissions ?? {});

	if (addressRules.length === 0) {
		return null;
	}

	const unconstrainedRule = addressRules.some((addressRule) => {
		return Object.keys(addressRule).length === 0;
	});

	if (unconstrainedRule) {
		return { [EMAILS_ALIAS_FIELD]: { _some: addressCondition } };
	}

	return {
		[EMAILS_ALIAS_FIELD]: {
			_some: { _and: [addressCondition, { _or: addressRules }] },
		},
	} as Filter;
}

function grantsField(grantedFields: string[] | null, fieldName: string) {
	return grantedFields?.includes('*') === true
		|| grantedFields?.includes(fieldName) === true;
}
