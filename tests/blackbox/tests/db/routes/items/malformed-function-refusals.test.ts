import { DeleteCollectionIfPresent } from '@common/functions';
import { defineSingularWriteFeature } from '../system/singular-write-steps';

const CREATED_COLLECTIONS = [
	'test_mfr_validation',
	'test_mfr_permission',
	'test_mfr_default',
	'test_mfr_saved',
];

defineSingularWriteFeature(
	'./tests/db/routes/items/malformed-function-refusals.feature',
	{
		async beforeFeature(vendor) {
			for (const collection of CREATED_COLLECTIONS) {
				await DeleteCollectionIfPresent(vendor, { collection });
			}
		},
		async afterFeature(vendor) {
			for (const collection of CREATED_COLLECTIONS) {
				await DeleteCollectionIfPresent(vendor, { collection });
			}
		},
	},
);
