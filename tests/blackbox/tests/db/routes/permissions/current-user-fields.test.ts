import { CreateCollection, DeleteCollection } from '@common/functions';
import { defineSingularWriteFeature } from '../system/singular-write-steps';

const NOTES = 'current_user_notes';

defineSingularWriteFeature(
	'./tests/db/routes/permissions/current-user-fields.feature',
	{
		async beforeFeature(vendor) {
			await CreateCollection(vendor, {
				collection: NOTES,
				fields: ['label', 'owner', 'city'].map((field) => {
					return { field, type: 'string', meta: {}, schema: {} };
				}),
			});
		},
		async afterFeature(vendor) {
			await DeleteCollection(vendor, { collection: NOTES });
		},
	},
);
