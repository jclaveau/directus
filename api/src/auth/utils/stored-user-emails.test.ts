import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, expect, test } from 'vitest';
import { fetchEmailByAddress, lockEmailByAddress } from './stored-user-emails.js';

const mockedKnex = knex.default({ client: MockClient, dialect: 'pg' });
const knexTracker = createTracker(mockedKnex);

afterEach(() => {
	knexTracker.reset();
});

test('fetchEmailByAddress matches the folded address', async () => {
	knexTracker.on.select('directus_user_emails').response({
		id: 'email-1',
		user: 'ann',
		address: 'Ann@Example.com',
	});

	expect(await fetchEmailByAddress(mockedKnex, 'ann@example.com')).toStrictEqual({
		id: 'email-1',
		user: 'ann',
		address: 'Ann@Example.com',
	});

	expect(knexTracker.history.select[0]!.sql).toBe(
		'select * from "directus_user_emails"'
		+ ' where LOWER("address") = LOWER($1) limit $2',
	);

	expect(knexTracker.history.select[0]!.bindings).toStrictEqual([
		'ann@example.com',
		1,
	]);
});

test('fetchEmailByAddress finds no row of an unknown address', async () => {
	knexTracker.on.select('directus_user_emails').response(undefined);

	expect(await fetchEmailByAddress(mockedKnex, 'eve@example.com')).toBe(undefined);
});

test('lockEmailByAddress locks the row of the folded address', async () => {
	knexTracker.on.select('directus_user_emails').response({
		id: 'email-1',
		user: 'ann',
		address: 'Ann@Example.com',
	});

	expect(await lockEmailByAddress(mockedKnex, 'ann@example.com')).toStrictEqual({
		id: 'email-1',
		user: 'ann',
		address: 'Ann@Example.com',
	});

	expect(knexTracker.history.select[0]!.sql).toBe(
		'select * from "directus_user_emails"'
		+ ' where LOWER("address") = LOWER($1) limit $2 for update',
	);

	expect(knexTracker.history.select[0]!.bindings).toStrictEqual([
		'ann@example.com',
		1,
	]);
});
