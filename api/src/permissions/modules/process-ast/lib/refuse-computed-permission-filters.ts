import type { Permission, SchemaOverview } from '@directus/types';
import {
	refuseComputedUserField,
} from '../../../../utils/computed-user-fields.js';
import { parseFilterKey } from '../../../../utils/parse-filter-key.js';
import { extractPathsFromQuery } from '../utils/extract-paths-from-query.js';
import { findRelatedCollection } from '../utils/find-related-collection.js';

/**
 * A permission's filter is a SQL clause of the read too: one naming a computed
 * user field, directly or through a relation, is refused as a query's filter is.
 *
 * @throws InvalidQueryError naming the computed field
 */
export function refuseComputedPermissionFilters(
	permissions: Permission[],
	schema: SchemaOverview,
) {
	for (const checkedPermission of permissions) {
		if (!checkedPermission.permissions) {
			continue;
		}

		const { readOnlyPaths } = extractPathsFromQuery({
			filter: checkedPermission.permissions,
		});

		for (const filterPath of readOnlyPaths) {
			let collectionContext: string | null = checkedPermission.collection;

			for (const pathPart of filterPath) {
				if (collectionContext === null) {
					break;
				}

				refuseComputedUserField(
					collectionContext,
					parseFilterKey(pathPart).fieldName,
				);

				collectionContext = findRelatedCollection(
					collectionContext,
					pathPart,
					schema,
				);
			}
		}
	}
}
