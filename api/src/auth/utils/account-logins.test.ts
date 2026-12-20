import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, expect, test, vi } from 'vitest';
import { listAccountProviders } from './account-logins.js';

vi.mock('@directus/env', () => {
	return {
		useEnv: () => {
			return {
				AUTH_PROVIDERS: ['google', 'email', 'staff'],
				AUTH_EMAIL_PROTOCOL: 'password',
				AUTH_STAFF_PROTOCOL: 'password',
			};
		},
	};
});

vi.mock('../auth-providers.js', () => {
	return {
		findProviderNameByKind: (kind: string) => {
			return { google: 'google', default: 'email' }[kind];
		},
	};
});

const mockedKnex = knex.default({ client: MockClient, dialect: 'pg' });
const knexTracker = createTracker(mockedKnex);

afterEach(() => {
	knexTracker.reset();
});

test.each([
	{
		title: 'its identities, then its first password provider',
		identityRows: [{ kind: 'google' }, { kind: 'removed' }, { kind: 'google' }],
		accountRow: { password: 'hash' },
		providerNames: ['google', 'email'],
	},
	{
		title: 'a password provider once',
		identityRows: [{ kind: 'default' }],
		accountRow: { password: 'hash' },
		providerNames: ['email'],
	},
	{
		title: 'no password provider without a password',
		identityRows: [{ kind: 'google' }],
		accountRow: { password: null },
		providerNames: ['google'],
	},
	{
		title: 'none of an account that is gone',
		identityRows: [],
		accountRow: undefined,
		providerNames: [],
	},
])('listAccountProviders names $title', async (
	{ identityRows, accountRow, providerNames },
) => {
	knexTracker.on.select('directus_user_identities').response(identityRows);
	knexTracker.on.select('directus_users').response(accountRow);

	expect(await listAccountProviders(mockedKnex, 'ann'))
		.toStrictEqual(providerNames);

	expect(knexTracker.history.select[0]!.sql).toBe(
		'select "kind", "email" from "directus_user_identities" where "user" = $1'
		+ ' and not "kind" = $2 order by "date_created" asc, "id" asc',
	);

	expect(knexTracker.history.select[0]!.bindings)
		.toStrictEqual(['ann', 'mail-link']);
});

test('listAccountProviders reads no mail-link identity', async () => {
	knexTracker.on.select('directus_user_identities').response([]);
	knexTracker.on.select('directus_users').response({ password: 'hash' });

	expect(await listAccountProviders(mockedKnex, 'ann'))
		.toStrictEqual(['email']);

	expect(knexTracker.history.select[0]!.sql).toBe(
		'select "kind", "email" from "directus_user_identities" where "user" = $1'
		+ ' and not "kind" = $2 order by "date_created" asc, "id" asc',
	);

	expect(knexTracker.history.select[0]!.bindings)
		.toStrictEqual(['ann', 'mail-link']);
});
