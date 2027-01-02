import { oneLine } from '@directus/utils';
import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, expect, test } from 'vitest';
import { fetchIdentityByKindValue } from './stored-user-identities.js';

const db = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
});

test(oneLine`
	fetchIdentityByKindValue matches the kind and the folded value (83 A)
`, async () => {
	tracker.on.select('directus_user_identities').response({
		id: '5b1f6c2a-7e3d-4c8b-a9f0-2d1e3c4b5a69',
		value: 'Ann@Example.com',
	});

	expect(await fetchIdentityByKindValue(db, 'email', 'Ann@Example.com')).toEqual({
		id: '5b1f6c2a-7e3d-4c8b-a9f0-2d1e3c4b5a69',
		value: 'Ann@Example.com',
	});

	expect(tracker.history.select[0]!.sql).toBe(
		'select * from "directus_user_identities"'
		+ ' where "kind" = $1 and LOWER("value") = LOWER($2) limit $3',
	);

	expect(tracker.history.select[0]!.bindings).toEqual([
		'email',
		'Ann@Example.com',
		1,
	]);
});
