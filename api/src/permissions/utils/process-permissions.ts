import type { Accountability, Permission } from '@directus/types';
import { parseStoredFilter, parseStoredPreset } from '../../utils/parse-filter.js';

export interface ProcessPermissionsOptions {
	permissions: Permission[];
	accountability: Pick<Accountability, 'user' | 'role' | 'roles'>;
	permissionsContext: Record<string, any>;
}

export function processPermissions({ permissions, accountability, permissionsContext }: ProcessPermissionsOptions) {
	return permissions.map((permission) => {
		return {
			...permission,
			permissions: parseStoredFilter(
				permission.permissions,
				accountability,
				permissionsContext,
			),
			validation: parseStoredFilter(
				permission.validation,
				accountability,
				permissionsContext,
			),
			presets: parseStoredPreset(
				permission.presets,
				accountability,
				permissionsContext,
			),
		};
	});
}
