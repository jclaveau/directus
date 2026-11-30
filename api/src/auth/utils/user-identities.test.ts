import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, expect, test } from 'vitest';
import {
	fetchIdentityByKindValue,
	fetchPasswordLoginIdentity,
	fetchPasswordAddress,
} from './user-identities.js';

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

	expect(await fetchIdentityByKindValue(db, 'password', 'Ann@Example.com')).toEqual({
		id: '5b1f6c2a-7e3d-4c8b-a9f0-2d1e3c4b5a69',
		value: 'Ann@Example.com',
	});

	expect(tracker.history.select[0]!.bindings).toEqual([
		'password',
		'ann@example.com',
		1,
	]);
});

test('fetchPasswordLoginIdentity takes a verified or first password', async () => {
	tracker.on.select('directus_user_identities').response(undefined);

	expect(await fetchPasswordLoginIdentity(db, 'Ann@Example.com')).toBe(undefined);

	expect(tracker.history.select[0]!.sql).toBe(
		'select "identity".* from "directus_user_identities" as "identity"'
		+ ' where "identity"."kind" = ? and LOWER("identity"."value") = ?'
		+ ' and ("identity"."verified" = ?'
		+ ' or (("identity"."primary" = ?'
		+ ' or (not exists (select 1 from "directus_user_identities" as "flagged"'
		+ ' where "flagged"."user" = "identity"."user"'
		+ ' and "flagged"."primary" = ?)'
		+ ' and not exists (select 1 from "directus_user_identities" as "older"'
		+ ' where "older"."user" = "identity"."user"'
		+ ' and ("older"."date_created" < "identity"."date_created"'
		+ ' or ("older"."date_created" = "identity"."date_created"'
		+ ' and "older"."id" < "identity"."id"))))))) limit ?',
	);

	expect(tracker.history.select[0]!.bindings).toEqual([
		'password',
		'ann@example.com',
		true,
		true,
		true,
		1,
	]);
});

test('fetchPasswordAddress is null for an account without an email', async () => {
	tracker.on.select('directus_user_identities').response([
		{ kind: 'github', value: '12345', provider_email: null },
	]);

	expect(await fetchPasswordAddress(db, '0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f'))
		.toBe(null);
});

test('fetchPasswordAddress returns the email shown first', async () => {
	tracker.on.select('directus_user_identities').response([
		{ kind: 'password', value: 'ann@example.com', provider_email: null },
		{ kind: 'password', value: 'ann.old@example.com', provider_email: null },
	]);

	expect(await fetchPasswordAddress(db, '0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f'))
		.toBe('ann@example.com');
});

test('fetchPasswordAddress takes an SSO row email (point 8 A)', async () => {
	tracker.on.select('directus_user_identities').response([
		{ kind: 'github', value: '12345', provider_email: 'bob@example.com' },
		{ kind: 'password', value: 'bob.old@example.com', provider_email: null },
	]);

	expect(await fetchPasswordAddress(db, '0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f'))
		.toBe('bob@example.com');
});

test('fetchPasswordAddress skips an SSO row with no email (point 8 A)', async () => {
	tracker.on.select('directus_user_identities').response([
		{ kind: 'github', value: '12345', provider_email: null },
		{ kind: 'password', value: 'bob@example.com', provider_email: null },
	]);

	expect(await fetchPasswordAddress(db, '0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f'))
		.toBe('bob@example.com');
});

test('fetchPasswordAddress orders the flagged row, then the oldest', async () => {
	tracker.on.select('directus_user_identities').response([]);

	await fetchPasswordAddress(db, '0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f');

	expect(tracker.history.select[0]!.sql).toBe(
		'select "kind", "value", "provider_email" from "directus_user_identities"'
		+ ' where "user" = ?'
		+ ' order by "primary" desc, "date_created" asc, "id" asc',
	);

	expect(tracker.history.select[0]!.bindings).toEqual([
		'0d2f8a3e-6d1c-4a5b-9e7f-1c2b3a4d5e6f',
	]);
});
