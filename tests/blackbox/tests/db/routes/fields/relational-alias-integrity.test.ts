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
	'unset_item',
	'unset_owner',
	'taken_field_item',
	'taken_field_owner',
	'taken_alias_item',
	'taken_alias_owner',
	'empty_item',
	'empty_owner',
	'moved_item',
	'moved_owner',
	'moved_other',
];

// Refused, so never created: the clean-up accepts their absence.
const REFUSED_COLLECTIONS = ['inline_owner'];

defineSpawnedWriteFeature(
	'./tests/db/routes/fields/relational-alias-integrity.feature',
	{
		envOverrides: {},
		async beforeFeature(vendor) {
			for (const collection of [...CREATED_COLLECTIONS, ...REFUSED_COLLECTIONS]) {
				await DeleteCollectionIfPresent(vendor, { collection });
			}
		},
		async afterFeature(vendor) {
			for (const collection of CREATED_COLLECTIONS) {
				await DeleteCollection(vendor, { collection });
			}

			for (const collection of REFUSED_COLLECTIONS) {
				await DeleteCollectionIfPresent(vendor, { collection });
			}
		},
	},
);
