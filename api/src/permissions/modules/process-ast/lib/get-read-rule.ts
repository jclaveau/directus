import type { Filter, Permission } from '@directus/types';
import { hasItemPermissions } from '../utils/has-item-permissions.js';
import { getCases } from './get-cases.js';

/**
 * The rules a row of the collection meets one of to be read: `null` when it is read
 * whatever it holds, none when the permissions read no row of it
 */
export function getReadRule(
	collection: string,
	permissions: Permission[],
): Filter[] | null {
	if (
		permissions.length === 0
		|| permissions.some((permission) => {
			return permission.collection === collection
				&& !hasItemPermissions(permission);
		})
	) {
		return null;
	}

	return getCases(collection, permissions, []).cases;
}
