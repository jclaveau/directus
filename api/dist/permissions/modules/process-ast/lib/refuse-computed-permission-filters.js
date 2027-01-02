import { findRelatedCollection } from "../utils/find-related-collection.js";
import { parseFilterKey } from "../../../../utils/parse-filter-key.js";
import { refuseComputedUserField } from "../../../../utils/computed-user-fields.js";
import { extractPathsFromQuery } from "../utils/extract-paths-from-query.js";

//#region src/permissions/modules/process-ast/lib/refuse-computed-permission-filters.ts
/**
* A permission's filter is a SQL clause of the read too: one naming a computed
* user field, directly or through a relation, is refused as a query's filter is.
*
* @throws InvalidQueryError naming the computed field
*/
function refuseComputedPermissionFilters(permissions, schema) {
	for (const checkedPermission of permissions) {
		if (!checkedPermission.permissions) continue;
		const { readOnlyPaths } = extractPathsFromQuery({ filter: checkedPermission.permissions });
		for (const filterPath of readOnlyPaths) {
			let collectionContext = checkedPermission.collection;
			for (const pathPart of filterPath) {
				if (collectionContext === null) break;
				refuseComputedUserField(collectionContext, parseFilterKey(pathPart).fieldName);
				collectionContext = findRelatedCollection(collectionContext, pathPart, schema);
			}
		}
	}
}

//#endregion
export { refuseComputedPermissionFilters };