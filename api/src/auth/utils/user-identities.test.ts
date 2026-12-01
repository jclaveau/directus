import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, expect, test } from 'vitest';
import { fetchIdentityByKindValue } from './user-identities.js';

const db = knex.default({ client: MockClient });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
});

test('fetchIdentityByKindValue matches the kind and the lowered value', async () => {
	tracker.on.select('directus_user_identities').response({
		id: '5b1f6c2a-7e3d-4c8b-a9f0-2d1e3c4b5a69',
		value: 'Ann@Example.com',
	});

	expect(await fetchIdentityByKindValue(db, 'email', 'Ann@Example.com')).toEqual({
		id: '5b1f6c2a-7e3d-4c8b-a9f0-2d1e3c4b5a69',
		value: 'Ann@Example.com',
	});

	expect(tracker.history.select[0]!.bindings).toEqual([
		'email',
		'ann@example.com',
		1,
	]);
});
