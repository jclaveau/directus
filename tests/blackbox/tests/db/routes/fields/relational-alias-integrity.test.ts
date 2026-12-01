import {
	DeleteCollection,
	DeleteCollectionIfPresent,
} from '@common/functions';
import { defineSpawnedWriteFeature } from '../system/spawned-write-steps';

// Items before owners: an item's foreign key references its owner.
const CREATED_COLLECTIONS = [
	'order_item',
	'order_owner',
	'first_owner',
	'delete_item',
	'delete_owner',
	'rename_item',
	'rename_owner',
];

defineSpawnedWriteFeature(
	'./tests/db/routes/fields/relational-alias-integrity.feature',
	{
		envOverrides: {},
		async beforeFeature(vendor) {
			for (const collection of CREATED_COLLECTIONS) {
				await DeleteCollectionIfPresent(vendor, { collection });
			}
		},
		async afterFeature(vendor) {
			for (const collection of CREATED_COLLECTIONS) {
				await DeleteCollection(vendor, { collection });
			}
		},
	},
);
