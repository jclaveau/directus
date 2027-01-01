import { DeleteCollectionIfPresent } from '@common/functions';
import { USER } from '@common/variables';
import request from 'supertest';
import { expect } from 'vitest';
import { defineSpawnedWriteFeature } from '../system/spawned-write-steps';

const AUTH = `Bearer ${USER.ADMIN.TOKEN}`;
const NOTES_COLLECTION = 'query_syntax_version_notes';

// Read from the instance before the scenarios: `<admin>` in a row.
let adminId: string | undefined;

defineSpawnedWriteFeature('./tests/db/routes/items/query-syntax-version.feature', {
	envOverrides: { QUERY_LIMIT_DEFAULT: '2', QUERY_LIMIT_MAX: '10' },
	// Created through the feature's own instance, so its schema holds it.
	async beforeFeature(vendor, instanceUrl) {
		await DeleteCollectionIfPresent(vendor, { collection: NOTES_COLLECTION });

		const createdCollection = await request(instanceUrl)
			.post('/collections')
			.send({
				collection: NOTES_COLLECTION,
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
					{ field: 'owner', type: 'uuid', meta: {} },
				],
			})
			.set('Authorization', AUTH);

		expect(createdCollection.statusCode).toEqual(200);

		const adminUser = await request(instanceUrl)
			.get('/users/me')
			.query({ fields: 'id' })
			.set('Authorization', AUTH);

		expect(adminUser.statusCode).toEqual(200);
		adminId = adminUser.body.data.id;
	},
	knownKeys() {
		if (adminId === undefined) {
			throw new Error('The admin id is read before the scenarios run');
		}

		return { admin: adminId };
	},
	// Dropped through the instance that created it: the main instance's schema
	// may not hold it.
	async afterFeature(_vendor, instanceUrl) {
		const deletedCollection = await request(instanceUrl)
			.delete(`/collections/${NOTES_COLLECTION}`)
			.set('Authorization', AUTH);

		expect(deletedCollection.statusCode).toEqual(204);
	},
});
