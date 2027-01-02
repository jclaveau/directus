import { defineSpawnedWriteFeature } from '../system/spawned-write-steps';

defineSpawnedWriteFeature(
	'./tests/db/routes/users/identity-delete-disallowed.feature',
	{ envOverrides: { USER_IDENTITY_DELETE_ALLOWED: 'false' } },
);
