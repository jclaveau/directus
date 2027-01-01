import { DeleteCollectionIfPresent } from '@common/functions';
import { USER } from '@common/variables';
import request from 'supertest';
import { expect } from 'vitest';
import { defineSpawnedWriteFeature } from '../system/spawned-write-steps';

const AUTH = `Bearer ${USER.ADMIN.TOKEN}`;
const NOTES = 'query_syntax_version_notes';

defineSpawnedWriteFeature('./tests/db/routes/items/query-syntax-version.feature', {
	envOverrides: {},
	// Created through the feature's own instance, so its schema holds it.
	async beforeFeature(vendor, instanceUrl) {
		await DeleteCollectionIfPresent(vendor, { collection: NOTES });

		const created = await request(instanceUrl)
			.post('/collections')
			.send({
				collection: NOTES,
				schema: {},
				meta: {},
				fields: [
					{
						field: 'id',
						type: 'uuid',
						meta: { hidden: true, readonly: true, special: ['uuid'] },
						schema: {
							is_primary_key: true,
							length: 36,
							has_auto_increment: false,
						},
					},
					{ field: 'label', type: 'string', meta: {} },
					{ field: 'batch', type: 'string', meta: {} },
					{ field: 'due', type: 'timestamp', meta: {} },
				],
			})
			.set('Authorization', AUTH);

		expect(created.statusCode).toEqual(200);
	},
	// Dropped through the instance that created it: the main instance's schema
	// may not hold it.
	async afterFeature(_vendor, instanceUrl) {
		const deleted = await request(instanceUrl)
			.delete(`/collections/${NOTES}`)
			.set('Authorization', AUTH);

		expect(deleted.statusCode).toEqual(204);
	},
});
