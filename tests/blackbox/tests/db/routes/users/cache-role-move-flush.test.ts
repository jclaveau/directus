import {
	DeleteCollection,
	DeleteCollectionIfPresent,
} from '@common/functions';
import { defineSpawnedWriteFeature } from '../system/spawned-write-steps';

const COLLECTIONS = ['cache_role_move_notes', 'cache_role_move_cities'];

defineSpawnedWriteFeature(
	'./tests/db/routes/users/cache-role-move-flush.feature',
	{
		envOverrides: {
			CACHE_ENABLED: 'true',
			CACHE_STATUS_HEADER: 'x-cache-status',
			CACHE_AUTO_PURGE: 'false',
			CACHE_STORE: 'memory',
			CACHE_NAMESPACE: 'directus-cache-role-move-flush',
		},
		async beforeFeature(vendor) {
			for (const collection of COLLECTIONS) {
				await DeleteCollectionIfPresent(vendor, { collection });
			}
		},
		async afterFeature(vendor) {
			for (const collection of COLLECTIONS) {
				await DeleteCollection(vendor, { collection });
			}
		},
	},
);
