import { parseStoredFilter, parseStoredPreset } from "../../utils/parse-filter.js";

//#region src/permissions/utils/process-permissions.ts
function processPermissions({ permissions, accountability, permissionsContext }) {
	return permissions.map((permission) => {
		return {
			...permission,
			permissions: parseStoredFilter(permission.permissions, accountability, permissionsContext),
			validation: parseStoredFilter(permission.validation, accountability, permissionsContext),
			presets: parseStoredPreset(permission.presets, accountability, permissionsContext)
		};
	});
}

//#endregion
export { processPermissions };