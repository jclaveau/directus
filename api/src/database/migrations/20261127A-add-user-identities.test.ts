import { oneLine } from '@directus/utils';
import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { down, up } from './20261127A-add-user-identities.js';

vi.mock('@directus/env', () => {
	return {
		useEnv: () => {
			return {
				AUTH_PROVIDERS: 'github,own,old,staff',
				AUTH_GITHUB_PROTOCOL: 'oauth2',
				AUTH_OWN_PROTOCOL: 'password',
				AUTH_OLD_PROTOCOL: 'local',
				AUTH_STAFF_DRIVER: 'local',
			};
		},
	};
});

vi.mock('node:crypto', async (importOriginal) => {
	return {
		...await importOriginal<typeof import('node:crypto')>(),
		randomUUID: () => '8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
	};
});

const db = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
});

describe('up', () => {
	it('gives an SSO user its address and its SSO identity (168 A)', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_764_460_800_000);

		tracker.on.select('directus_users').response([{
			id: 'ada',
			email: 'ada@x.test',
			provider: 'github',
			external_identifier: '12345',
			auth_data: null,
		}]);

		tracker.on.insert('directus_user_').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.insert.map((query) => query.bindings)).toStrictEqual([
			[
				'ada@x.test',
				true,
				new Date(1_764_460_800_000),
				'8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
				'ada',
			],
			[
				null,
				new Date(1_764_460_800_000),
				null,
				'8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
				'github',
				'ada',
				'12345',
			],
		]);
	});

	it(oneLine`
		maps each dropped column a users read lists on its own, each permission
		with its own rule (11 A, 37 B, 103 A, 109 B)
	`, async () => {
		tracker.on.select('directus_permissions').response([
			{
				id: 1,
				policy: 'editor',
				action: 'read',
				permissions: { id: { _eq: '$CURRENT_USER' } },
				fields: 'first_name,email',
			},
			{
				id: 3,
				policy: 'editor',
				action: 'read',
				permissions: { status: { _eq: 'active' } },
				fields: 'email',
			},
			{
				id: 4,
				policy: 'viewer',
				action: 'read',
				permissions: null,
				fields: '*',
			},
			{
				id: 5,
				policy: 'guest',
				action: 'read',
				permissions: null,
				fields: 'first_name',
			},
			{
				id: 6,
				policy: 'support',
				action: 'read',
				permissions: null,
				fields: 'id,external_identifier',
			},
			{
				id: 7,
				policy: 'auditor',
				action: 'read',
				permissions: null,
				fields: 'provider,id',
			},
			{
				id: 8,
				policy: 'mailer',
				action: 'read',
				permissions: null,
				fields: 'email,first_name,external_identifier',
			},
			{
				id: 9,
				policy: 'linker',
				action: 'read',
				permissions: null,
				fields: 'external_identifier,provider',
			},
		]);

		tracker.on.select('directus_users').response([]);
		tracker.on.update('directus_permissions').response([]);
		tracker.on.insert('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.update.map((query) => query.bindings)).toStrictEqual([
			['first_name,emails,contact_email', 1],
			['emails,contact_email', 3],
			['id,identities', 6],
			['identities,id', 7],
			['emails,contact_email,identities,primary_identifier,first_name', 8],
			['identities', 9],
		]);

		expect(tracker.history.insert.map((query) => query.bindings)).toStrictEqual([
			[
				'read',
				'directus_user_emails',
				'id,address,contact,date_created',
				'{"user":{"id":{"_eq":"$CURRENT_USER"}}}',
				'editor',
			],
			[
				'read',
				'directus_user_emails',
				'id,address,contact,date_created',
				'{"user":{"status":{"_eq":"active"}}}',
				'editor',
			],
			[
				'read',
				'directus_user_emails',
				'id,address,contact,date_created',
				'{}',
				'viewer',
				'read',
				'directus_user_identities',
				'id,kind,value,date_created',
				'{}',
				'viewer',
			],
			[
				'read',
				'directus_user_identities',
				'id,kind,value,date_created',
				'{}',
				'support',
			],
			[
				'read',
				'directus_user_identities',
				'id,kind,date_created',
				'{}',
				'auditor',
			],
			[
				'read',
				'directus_user_emails',
				'id,address,contact,date_created',
				'{}',
				'mailer',
				'read',
				'directus_user_identities',
				'id,kind,value,date_created',
				'{}',
				'mailer',
			],
			[
				'read',
				'directus_user_identities',
				'id,kind,value,date_created',
				'{}',
				'linker',
			],
		]);
	});

	it(oneLine`
		drops external_identifier and provider from a users write, its email
		becoming emails (11 A, 109 B)
	`, async () => {
		tracker.on.select('directus_permissions').response([
			{
				id: 2,
				policy: 'editor',
				action: 'update',
				permissions: null,
				fields: 'email',
			},
			{
				id: 10,
				policy: 'linker',
				action: 'update',
				permissions: null,
				fields: 'first_name,external_identifier,provider',
			},
		]);

		tracker.on.select('directus_users').response([]);
		tracker.on.update('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.update.map((query) => query.bindings)).toStrictEqual([
			['emails', 2],
			['first_name', 10],
		]);

		expect(tracker.history.insert).toStrictEqual([]);
	});

	it('drops auth_data, which up() drops too, from a users read', async () => {
		tracker.on.select('directus_permissions').response([
			{
				id: 3,
				policy: 'reader',
				action: 'read',
				permissions: null,
				fields: 'id,first_name,auth_data',
			},
		]);

		tracker.on.select('directus_users').response([]);
		tracker.on.update('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.update.map((query) => query.bindings)).toStrictEqual([
			['id,first_name', 3],
		]);

		expect(tracker.history.insert).toStrictEqual([]);
	});

	it(oneLine`
		grants a policy an identity read once when two of its users reads map
		to it (109 B)
	`, async () => {
		tracker.on.select('directus_permissions').response([
			{
				id: 7,
				policy: 'auditor',
				action: 'read',
				permissions: null,
				fields: 'provider,id',
			},
			{
				id: 11,
				policy: 'auditor',
				action: 'read',
				permissions: null,
				fields: 'provider',
			},
		]);

		tracker.on.select('directus_users').response([]);
		tracker.on.update('directus_permissions').response([]);
		tracker.on.insert('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.insert.map((query) => query.bindings)).toStrictEqual([
			[
				'read',
				'directus_user_identities',
				'id,kind,date_created',
				'{}',
				'auditor',
			],
		]);
	});

	it(oneLine`
		rewrites a rule on $CURRENT_USER.email to the user's addresses (78 D)
	`, async () => {
		tracker.on.select('directus_permissions').response([
			{
				id: 7,
				policy: 'customer',
				action: 'read',
				permissions: { owner_email: { _eq: '$CURRENT_USER.email' } },
				validation: null,
				fields: 'id',
			},
			{
				id: 8,
				policy: 'customer',
				action: 'update',
				permissions: null,
				validation: '{"owner_email":{"_eq":"$CURRENT_USER.email"}}',
				fields: 'id',
			},
		]);

		tracker.on.select('directus_users').response([]);
		tracker.on.update('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.update.map((query) => query.bindings)).toStrictEqual([
			['{"owner_email":{"_in":"$CURRENT_USER.emails.address"}}', 7],
			['{"owner_email":{"_in":"$CURRENT_USER.emails.address"}}', 8],
		]);
	});

	it(oneLine`
		refuses a password user holding an external_identifier or auth_data,
		before any change (84 A)
	`, async () => {
		tracker.on.select('directus_users').response([
			{
				id: 'bob',
				email: 'bob@x.test',
				provider: 'default',
				external_identifier: 'bob-ldap',
				auth_data: null,
			},
			{
				id: 'ann',
				email: 'ann@x.test',
				provider: 'default',
				external_identifier: null,
				auth_data: '{"token":"ann"}',
			},
			{
				id: 'ada',
				email: 'ada@x.test',
				provider: 'github',
				external_identifier: '12345',
				auth_data: '{"token":"ada"}',
			},
		]);

		tracker.on.any(() => true).response([]);

		await expect(up(db)).rejects.toStrictEqual(new Error(oneLine`
			The password users ["bob","ann"] hold an external_identifier or
			auth_data this migration drops: clear them, then migrate.
		`));

		expect(tracker.history.all.map((query) => query.sql)).not.toContainEqual(
			expect.stringContaining('create table'),
		);
	});

	it(oneLine`
		moves a users read rule on "email" onto the user's addresses, at the
		top or inside _and/_or (86 C')
	`, async () => {
		tracker.on.select('directus_permissions').response([
			{
				id: 5,
				policy: 'staff',
				action: 'read',
				permissions: { email: { _ends_with: '@x.test' } },
				validation: null,
				fields: 'id',
			},
			{
				id: 6,
				policy: 'staff',
				action: 'read',
				permissions: '{"_and":[{"status":{"_eq":"active"}},'
					+ '{"_or":[{"email":{"_eq":"boss@x.test"}}]}]}',
				validation: null,
				fields: 'id',
			},
		]);

		tracker.on.select('directus_users').response([]);
		tracker.on.update('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.update.map((query) => query.bindings)).toStrictEqual([
			['{"emails":{"_some":{"address":{"_ends_with":"@x.test"}}}}', 5],
			[
				'{"_and":[{"status":{"_eq":"active"}},'
				+ '{"_or":[{"emails":{"_some":{"address":{"_eq":"boss@x.test"}}}}]}]}',
				6,
			],
		]);
	});

	it(oneLine`
		filters the rows a policy reads by its moved users rule (86 C')
	`, async () => {
		tracker.on.select('directus_permissions').response([{
			id: 5,
			policy: 'staff',
			action: 'read',
			permissions: { email: { _ends_with: '@x.test' } },
			validation: null,
			fields: '*',
		}]);

		tracker.on.select('directus_users').response([]);
		tracker.on.update('directus_permissions').response([]);
		tracker.on.insert('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.insert.map((query) => query.bindings)).toStrictEqual([
			[
				'read',
				'directus_user_emails',
				'id,address,contact,date_created',
				'{"user":{"emails":{"address":{"_ends_with":"@x.test"}}}}',
				'staff',
				'read',
				'directus_user_identities',
				'id,kind,value,date_created',
				'{"user":{"emails":{"address":{"_ends_with":"@x.test"}}}}',
				'staff',
			],
		]);
	});

	it(oneLine`
		filters the rows a policy reads by its moved rules under _and and _or
		(308 A)
	`, async () => {
		tracker.on.select('directus_permissions').response([{
			id: 6,
			policy: 'staff',
			action: 'read',
			permissions: '{"_and":[{"status":{"_eq":"active"}},'
				+ '{"_or":[{"email":{"_eq":"boss@x.test"}}]}]}',
			validation: null,
			fields: 'email',
		}]);

		tracker.on.select('directus_users').response([]);
		tracker.on.update('directus_permissions').response([]);
		tracker.on.insert('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.insert.map((query) => query.bindings)).toStrictEqual([
			[
				'read',
				'directus_user_emails',
				'id,address,contact,date_created',
				'{"user":{"_and":[{"status":{"_eq":"active"}},'
				+ '{"_or":[{"emails":{"address":{"_eq":"boss@x.test"}}}]}]}}',
				'staff',
			],
		]);
	});

	it(oneLine`
		refuses a users create rule on "email", before any change (86 C')
	`, async () => {
		tracker.on.select('directus_permissions').response([
			{
				id: 4854,
				policy: 'public',
				action: 'create',
				permissions: null,
				validation: '{"email":{"_regex":"^[^@]+@[^@]+$"}}',
				fields: 'email,password',
			},
			{
				id: 4855,
				policy: 'staff',
				action: 'create',
				permissions: { _and: [{ email: { _ends_with: '@x.test' } }] },
				validation: null,
				fields: '*',
			},
			{
				id: 4856,
				policy: 'staff',
				action: 'read',
				permissions: { email: { _ends_with: '@x.test' } },
				validation: null,
				fields: '*',
			},
		]);

		tracker.on.select('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await expect(up(db)).rejects.toStrictEqual(new Error(oneLine`
			The permissions [4854,4855] validate "email" on a directus_users
			create, which emails replace: drop the rule, then migrate.
		`));

		expect(tracker.history.all.map((query) => query.sql)).not.toContainEqual(
			expect.stringContaining('create table'),
		);
	});

	it(oneLine`
		refuses every rule naming a dropped users column it does not move, before
		any change (315 A)
	`, async () => {
		tracker.on.select('from "directus_permissions" where').response([]);

		tracker.on.select('from "directus_permissions"').response([
			{
				id: 41,
				collection: 'directus_users',
				action: 'update',
				permissions: { email: { _ends_with: '@x.test' } },
				validation: null,
			},
			{
				id: 42,
				collection: 'directus_users',
				action: 'read',
				permissions: '{"_or":[{"provider":{"_eq":"github"}}]}',
				validation: null,
			},
			{
				id: 43,
				collection: 'directus_users',
				action: 'update',
				permissions: null,
				validation: '{"_and":[{"external_identifier":{"_null":true}}]}',
			},
			{
				id: 44,
				collection: 'article',
				action: 'read',
				permissions: { author: { email: { _ends_with: '@x.test' } } },
				validation: null,
			},
			{
				id: 45,
				collection: 'article',
				action: 'read',
				permissions: { reviewers: { _some: { person: { email: { _eq: 'a' } } } } },
				validation: null,
			},
			{
				id: 46,
				collection: 'article',
				action: 'read',
				permissions: { 'owner:directus_users': { provider: { _eq: 'a' } } },
				validation: null,
			},
			{
				id: 47,
				collection: 'directus_roles',
				action: 'read',
				permissions: {
					'$FOLLOW(directus_users, role)': { _some: { email: { _eq: 'a' } } },
				},
				validation: null,
			},
			{
				id: 48,
				collection: 'directus_files',
				action: 'read',
				permissions: { uploaded_by: { email: { _eq: 'a' } } },
				validation: null,
			},
			{
				id: 49,
				collection: 'article',
				action: 'read',
				permissions: { contact: { _in: ['$CURRENT_USER.email'] } },
				validation: null,
			},
			{
				id: 50,
				collection: 'article',
				action: 'read',
				permissions: { contact: { _eq: '$CURRENT_USER.boss.email' } },
				validation: null,
			},
			{
				id: 51,
				collection: 'article',
				action: 'create',
				permissions: null,
				validation: { contact: { _in: '$CURRENT_ROLE.users.email' } },
			},
			{
				id: 52,
				collection: 'directus_users',
				action: 'read',
				permissions: { 'count(auth_data)': { _gt: 0 } },
				validation: null,
			},
		]);

		tracker.on.select('directus_relations').response([
			{
				many_collection: 'article',
				many_field: 'author',
				one_collection: 'directus_users',
				one_field: null,
			},
			{
				many_collection: 'article_reviewer',
				many_field: 'article',
				one_collection: 'article',
				one_field: 'reviewers',
			},
			{
				many_collection: 'article_reviewer',
				many_field: 'person',
				one_collection: 'directus_users',
				one_field: null,
			},
			{
				many_collection: 'article',
				many_field: 'owner',
				one_collection: null,
				one_field: null,
			},
			{
				many_collection: 'directus_users',
				many_field: 'boss',
				one_collection: 'directus_users',
				one_field: null,
			},
		]);

		tracker.on.select('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await expect(up(db)).rejects.toStrictEqual(new Error(oneLine`
			The permissions [41,42,43,44,45,46,47,48,49,50,51,52] name a column of
			directus_users the emails and identities replace: rewrite them, then
			migrate.
		`));

		expect(tracker.history.all.map((query) => query.method)).toStrictEqual([
			'select',
			'select',
			'select',
			'select',
		]);
	});

	it(oneLine`
		migrates with the rules it moves itself, and the rules on a column of
		another collection named like a dropped one (315 A)
	`, async () => {
		tracker.on.select('from "directus_permissions" where').response([]);

		tracker.on.select('from "directus_permissions"').response([
			{
				id: 41,
				collection: 'directus_users',
				action: 'read',
				permissions: { email: { _eq: '$CURRENT_USER.email' } },
				validation: {},
			},
			{
				id: 42,
				collection: 'invoice',
				action: 'update',
				permissions: { email: { _ends_with: '@x.test' } },
				validation: { provider: { _eq: '$CURRENT_USER' } },
			},
			{
				id: 43,
				collection: 'invoice',
				action: 'read',
				permissions: { customer: { email: { _eq: '$CURRENT_USER.email' } } },
				validation: null,
			},
			{
				id: 44,
				collection: 'directus_users',
				action: 'update',
				permissions: { customer: { email: { _eq: 'a' } } },
				validation: null,
			},
		]);

		tracker.on.select('directus_relations').response([
			{
				many_collection: 'invoice',
				many_field: 'customer',
				one_collection: 'customer',
				one_field: null,
			},
			{
				many_collection: 'directus_users',
				many_field: 'customer',
				one_collection: 'customer',
				one_field: null,
			},
		]);

		tracker.on.select('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await expect(up(db)).resolves.toBeUndefined();

		expect(tracker.history.all.map((query) => query.sql)).toContain(
			'alter table "directus_users" drop column "email"',
		);
	});

	it(oneLine`
		rewrites a preset on $CURRENT_USER.email to the contact address, on any
		collection (330 B)
	`, async () => {
		tracker.on.select('from "directus_permissions" where').response([]);

		tracker.on.select('from "directus_permissions"').response([
			{
				id: 43,
				collection: 'test_article',
				action: 'create',
				presets: { contact: '$CURRENT_USER.email' },
			},
			{
				id: 44,
				collection: 'invoice',
				action: 'update',
				presets: '{"email":"$CURRENT_USER.email","lines":[{"by":'
					+ '"$CURRENT_USER.email"}],"owner":"$CURRENT_USER"}',
			},
			{
				id: 45,
				collection: 'test_article',
				action: 'create',
				presets: { title: 'email', author: '$CURRENT_USER.id' },
			},
		]);

		tracker.on.update('directus_permissions').response([]);
		tracker.on.select('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.update.map((query) => query.bindings)).toStrictEqual([
			['{"contact":"$CURRENT_USER.contact_email"}', 43],
			[
				'{"email":"$CURRENT_USER.contact_email","lines":[{"by":'
				+ '"$CURRENT_USER.contact_email"}],"owner":"$CURRENT_USER"}',
				44,
			],
		]);

		const permissionSelects = tracker.history.select.map((query) => query.sql);

		expect(permissionSelects).toContain(
			'select "id", "permissions", "validation", "presets"'
			+ ' from "directus_permissions"',
		);

		expect(permissionSelects).toContain(
			'select "id", "collection", "action", "permissions", "validation",'
			+ ' "presets" from "directus_permissions" order by "id" asc',
		);
	});

	it(oneLine`
		refuses the presets on a dropped users column with the rules on one,
		before any change (330 B)
	`, async () => {
		tracker.on.select('from "directus_permissions" where').response([]);

		tracker.on.select('from "directus_permissions"').response([
			{
				id: 41,
				collection: 'directus_users',
				action: 'create',
				presets: { email: 'x@x.test' },
			},
			{
				id: 42,
				collection: 'directus_users',
				action: 'update',
				presets: '{"provider":"github"}',
			},
			{
				id: 43,
				collection: 'directus_users',
				action: 'create',
				presets: { external_identifier: null },
			},
			{
				id: 44,
				collection: 'directus_users',
				action: 'create',
				presets: { auth_data: {} },
			},
			{
				id: 45,
				collection: 'test_article',
				action: 'create',
				presets: { source: '$CURRENT_USER.provider' },
			},
			{
				id: 46,
				collection: 'test_article',
				action: 'create',
				presets: { source: '$CURRENT_USER.external_identifier' },
			},
			{
				id: 47,
				collection: 'test_article',
				action: 'create',
				presets: { source: '$CURRENT_USER.auth_data' },
			},
			{
				id: 48,
				collection: 'test_article',
				action: 'create',
				presets: { author: { email: '$CURRENT_USER.email' } },
			},
			{
				id: 49,
				collection: 'test_article',
				action: 'create',
				presets: { email: 'x@x.test', contact: '$CURRENT_USER.email' },
			},
			{
				id: 50,
				collection: 'directus_users',
				action: 'update',
				permissions: { email: { _ends_with: '@x.test' } },
				presets: null,
			},
		]);

		tracker.on.select('directus_relations').response([{
			many_collection: 'test_article',
			many_field: 'author',
			one_collection: 'directus_users',
			one_field: null,
		}]);

		tracker.on.select('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await expect(up(db)).rejects.toStrictEqual(new Error(oneLine`
			The permissions [41,42,43,44,45,46,47,48,50] name a column of
			directus_users the emails and identities replace: rewrite them, then
			migrate.
		`));

		expect(tracker.history.all.map((query) => query.method)).toStrictEqual([
			'select',
			'select',
			'select',
			'select',
		]);
	});

	it(oneLine`
		rewrites a field validation on $CURRENT_USER.email to the user's
		addresses (331 A)
	`, async () => {
		tracker.on.select('directus_fields').response([
			{
				id: 7,
				collection: 'invoice',
				field: 'email',
				validation: { email: { _ends_with: '@x.test' } },
			},
			{
				id: 8,
				collection: 'invoice',
				field: 'sender',
				validation: '{"_and":[{"sender":{"_eq":"$CURRENT_USER.email"}},'
					+ '{"sender":{"_nnull":true}}]}',
			},
			{
				id: 9,
				collection: 'test_article',
				field: 'owner_email',
				validation: { owner_email: { _eq: '$CURRENT_USER.email' } },
			},
		]);

		tracker.on.update('directus_fields').response([]);
		tracker.on.select('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.update.map(({ sql, bindings }) => {
			return { sql, bindings };
		})).toStrictEqual([
			{
				sql: 'update "directus_fields" set "validation" = $1 where "id" = $2',
				bindings: [
					'{"_and":[{"sender":{"_in":"$CURRENT_USER.emails.address"}},'
					+ '{"sender":{"_nnull":true}}]}',
					8,
				],
			},
			{
				sql: 'update "directus_fields" set "validation" = $1 where "id" = $2',
				bindings: [
					'{"owner_email":{"_in":"$CURRENT_USER.emails.address"}}',
					9,
				],
			},
		]);

		const fieldSelects = tracker.history.select.map((query) => query.sql);

		expect(fieldSelects).toContain(
			'select "id", "validation" from "directus_fields"'
			+ ' where "validation" is not null',
		);

		expect(fieldSelects).toContain(
			'select "collection", "field", "validation" from "directus_fields"'
			+ ' where "validation" is not null'
			+ ' order by "collection" asc, "field" asc',
		);
	});

	it(oneLine`
		refuses the field validations on a dropped users column, before any
		change (331 A)
	`, async () => {
		tracker.on.select('directus_fields').response([
			{
				id: 7,
				collection: 'directus_users',
				field: 'nickname',
				validation: { email: { _ends_with: '@x.test' } },
			},
			{
				id: 8,
				collection: 'test_article',
				field: 'author',
				validation: { author: { external_identifier: { _null: true } } },
			},
			{
				id: 9,
				collection: 'test_article',
				field: 'owner_email',
				validation: { owner_email: { _eq: '$CURRENT_USER.email' } },
			},
			{
				id: 10,
				collection: 'test_article',
				field: 'sender',
				validation: '{"sender":{"_neq":"$CURRENT_USER.email"}}',
			},
			{
				id: 11,
				collection: 'test_article',
				field: 'source',
				validation: { source: { _eq: '$CURRENT_USER.provider' } },
			},
		]);

		tracker.on.select('directus_relations').response([{
			many_collection: 'test_article',
			many_field: 'author',
			one_collection: 'directus_users',
			one_field: null,
		}]);

		tracker.on.select('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await expect(up(db)).rejects.toStrictEqual(new Error(
			'The validations of ["directus_users.nickname","test_article.author",'
			+ '"test_article.sender","test_article.source"] name a column of'
			+ ' directus_users the emails and identities replace: rewrite them,'
			+ ' then migrate.',
		));

		expect(tracker.history.all.map((query) => query.method)).toStrictEqual([
			'select',
			'select',
			'select',
			'select',
			'select',
		]);
	});

	it(oneLine`
		links the admin who verified an address to its identity, unlinked on
		their delete (91 A')
	`, async () => {
		tracker.on.select('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.all.map((query) => query.sql)).toContain(
			'alter table "directus_user_identities" add constraint'
			+ ' "directus_user_identities_user_verified_foreign" foreign key'
			+ ' ("user_verified") references "directus_users" ("id")'
			+ ' on delete SET NULL',
		);
	});

	it('deletes the identities an address proves with it (301 A)', async () => {
		tracker.on.select('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.all.map((query) => query.sql)).toContain(
			'alter table "directus_user_identities" add constraint'
			+ ' "directus_user_identities_email_foreign" foreign key ("email")'
			+ ' references "directus_user_emails" ("id") on delete CASCADE',
		);
	});

	it('gives a password user its address, and no identity (168 A)', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_764_460_800_000);

		tracker.on.select('directus_users').response([{
			id: 'bob',
			email: 'bob@x.test',
			provider: 'default',
			external_identifier: null,
			auth_data: null,
		}]);

		tracker.on.insert('directus_user_').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.insert[0]!.bindings).toStrictEqual([
			'bob@x.test',
			true,
			new Date(1_764_460_800_000),
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
			'bob',
		]);
	});

	it(oneLine`
		gives a user of a password or local protocol provider its address only
	`, async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_764_460_800_000);

		tracker.on.select('directus_users').response([
			{
				id: 'own',
				email: 'own@x.test',
				provider: 'own',
				external_identifier: null,
				auth_data: null,
			},
			{
				id: 'old',
				email: 'old@x.test',
				provider: 'old',
				external_identifier: null,
				auth_data: null,
			},
		]);

		tracker.on.insert('directus_user_').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.insert[0]!.bindings).toStrictEqual([
			'own@x.test',
			true,
			new Date(1_764_460_800_000),
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
			'own',
			'old@x.test',
			true,
			new Date(1_764_460_800_000),
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
			'old',
		]);
	});

	it(oneLine`
		gives a user of an upstream AUTH_<P>_DRIVER=local provider its
		address only, as bootstrap migrates before the boot refuses the key
	`, async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_764_460_800_000);

		tracker.on.select('directus_users').response([{
			id: 'boss',
			email: 'boss@x.test',
			provider: 'staff',
			external_identifier: null,
			auth_data: null,
		}]);

		tracker.on.insert('directus_user_').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.insert[0]!.bindings).toStrictEqual([
			'boss@x.test',
			true,
			new Date(1_764_460_800_000),
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c1',
			'boss',
		]);
	});

	it('names the identity of the SSO sessions, none for the others', async () => {
		tracker.on.select('directus_users').response([]);
		tracker.on.update('directus_sessions').response([]);
		tracker.on.any(() => true).response([]);

		await up(db);

		expect(tracker.history.update.map((query) => query.sql)).toStrictEqual([
			'update "directus_sessions" set "identity" = (select "identity"."id"'
			+ ' from "directus_user_identities" as "identity"'
			+ ' where "identity"."user" = "directus_sessions"."user" limit $1)'
			+ ' where "user" is not null',
		]);
	});

	it('refuses two users holding one address, case aside', async () => {
		tracker.on.select('directus_users').response([
			{
				id: 'ada',
				email: 'ada@x.test',
				provider: 'default',
				external_identifier: null,
				auth_data: null,
			},
			{
				id: 'eve',
				email: 'ADA@x.test',
				provider: 'github',
				external_identifier: '777',
				auth_data: null,
			},
		]);

		await expect(up(db)).rejects.toStrictEqual(new Error(oneLine`
			directus_users holds one identity, case aside, on more than one user:
			["email","ada@x.test"] (users ["ada","eve"]). Give each user its own
			email and external identifier, then run the migrations again.
		`));

		expect(tracker.history.any).toStrictEqual([]);
	});
});

describe('down', () => {
	it('reverts the users permissions to email (points 11 A, 103 A)', async () => {
		tracker.on.select('directus_user_emails').response([]);
		tracker.on.select('directus_user_identities').response([]);

		tracker.on.select((query) => {
			return query.bindings.includes('directus_user_identities');
		}).response([]);

		tracker.on.select('directus_permissions').response([
			{
				id: 1,
				collection: 'directus_users',
				fields: 'first_name,emails,identities,contact_email',
			},
			{ id: 3, collection: 'directus_users', fields: '*' },
			{ id: 4, collection: 'directus_users', fields: 'id,primary_identifier' },
		]);

		tracker.on.update('directus_permissions').response([]);
		tracker.on.delete('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await down(db);

		expect(tracker.history.delete.map((query) => query.bindings)).toStrictEqual([
			['directus_user_emails', 'directus_user_identities'],
		]);

		expect(tracker.history.update.map((query) => query.bindings)).toStrictEqual([
			['first_name,email', 1],
			['id', 4],
		]);
	});

	it(oneLine`
		reverts identities to the columns its identities grant read, and the
		rules on addresses to email (8 A)
	`, async () => {
		tracker.on.select('directus_user_emails').response([]);
		tracker.on.select('directus_user_identities').response([]);

		tracker.on.select((query) => {
			return query.bindings.includes('directus_user_identities');
		}).response([
			{ policy: 'reader', fields: 'id,kind,value,date_created' },
			{ policy: 'kinder', fields: 'id,kind,date_created' },
		]);

		tracker.on.select('directus_permissions').response([
			{
				id: 1,
				policy: 'reader',
				collection: 'directus_users',
				action: 'read',
				fields: 'id,identities',
				permissions: null,
				validation: null,
			},
			{
				id: 2,
				policy: 'kinder',
				collection: 'directus_users',
				action: 'read',
				fields: 'id,identities',
				permissions: null,
				validation: null,
			},
			{
				id: 3,
				policy: 'reader',
				collection: 'directus_users',
				fields: 'id',
				permissions: JSON.stringify({
					emails: { _some: { address: { _ends_with: '@x.test' } } },
				}),
				validation: JSON.stringify({
					emails: {
						_some: { address: { _in: '$CURRENT_USER.emails.address' } },
					},
				}),
			},
			{
				id: 5,
				policy: 'reader',
				collection: 'articles',
				fields: '*',
				permissions: JSON.stringify({
					author_email: { _in: '$CURRENT_USER.emails.address' },
				}),
				validation: null,
			},
		]);

		tracker.on.update('directus_permissions').response([]);
		tracker.on.delete('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await down(db);

		expect(tracker.history.update.map((query) => query.bindings)).toStrictEqual([
			['id,provider,external_identifier', 1],
			['id,provider', 2],
			[
				'{"email":{"_ends_with":"@x.test"}}',
				'{"email":{"_eq":"$CURRENT_USER.email"}}',
				3,
			],
			['{"author_email":{"_eq":"$CURRENT_USER.email"}}', 5],
		]);
	});

	it(oneLine`
		reverts a field validation on the user's addresses to email (331 A)
	`, async () => {
		tracker.on.select('directus_fields').response([
			{
				id: 8,
				validation: '{"_and":[{"sender":'
					+ '{"_in":"$CURRENT_USER.emails.address"}}]}',
			},
			{ id: 9, validation: { title: { _nnull: true } } },
		]);

		tracker.on.update('directus_fields').response([]);
		tracker.on.any(() => true).response([]);

		await down(db);

		expect(tracker.history.update.map(({ sql, bindings }) => {
			return { sql, bindings };
		})).toStrictEqual([{
			sql: 'update "directus_fields" set "validation" = $1 where "id" = $2',
			bindings: ['{"_and":[{"sender":{"_eq":"$CURRENT_USER.email"}}]}', 8],
		}]);
	});

	it('reverts a preset on the contact address to email (330 B)', async () => {
		tracker.on.select('directus_user_emails').response([]);
		tracker.on.select('directus_user_identities').response([]);

		tracker.on.select((query) => {
			return query.bindings.includes('directus_user_identities');
		}).response([]);

		tracker.on.select('directus_permissions').response([
			{
				id: 43,
				collection: 'test_article',
				action: 'create',
				fields: '*',
				presets: { contact: '$CURRENT_USER.contact_email' },
			},
			{
				id: 44,
				collection: 'test_article',
				action: 'update',
				fields: '*',
				presets: '{"author":"$CURRENT_USER"}',
			},
		]);

		tracker.on.update('directus_permissions').response([]);
		tracker.on.delete('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await down(db);

		expect(tracker.history.update.map((query) => {
			return [query.sql, query.bindings];
		})).toStrictEqual([[
			'update "directus_permissions" set "presets" = $1 where "id" = $2',
			['{"contact":"$CURRENT_USER.email"}', 43],
		]]);

		const permissionSelects = tracker.history.select.map((query) => query.sql);

		expect(permissionSelects).toContainEqual(
			expect.stringContaining('"validation", "presets" from'),
		);
	});

	it(oneLine`
		drops identities from a users create or update, which up() never
		grants (8 A)
	`, async () => {
		tracker.on.select('directus_user_emails').response([]);
		tracker.on.select('directus_user_identities').response([]);

		tracker.on.select((query) => {
			return query.bindings.includes('directus_user_identities');
		}).response([
			{ policy: 'reader', fields: 'id,kind,value,date_created' },
		]);

		tracker.on.select('directus_permissions').response([
			{
				id: 6,
				policy: 'reader',
				collection: 'directus_users',
				action: 'update',
				fields: 'first_name,identities',
				permissions: null,
				validation: null,
			},
			{
				id: 7,
				policy: 'reader',
				collection: 'directus_users',
				action: 'create',
				fields: 'emails,identities',
				permissions: null,
				validation: null,
			},
		]);

		tracker.on.update('directus_permissions').response([]);
		tracker.on.delete('directus_permissions').response([]);
		tracker.on.any(() => true).response([]);

		await down(db);

		expect(tracker.history.update.map((query) => query.bindings)).toStrictEqual([
			['first_name', 6],
			['email', 7],
		]);
	});

	it('copies the address and the SSO identity back', async () => {
		tracker.on.select('directus_user_emails').response([{
			user: 'ada',
			address: 'ada@x.test',
		}]);

		tracker.on.select('directus_user_identities').response([{
			user: 'ada',
			kind: 'github',
			value: '12345',
			email: '<adr>',
			auth_data: null,
		}]);

		tracker.on.update('directus_users').response([]);
		tracker.on.any(() => true).response([]);

		await down(db);

		expect(tracker.history.update[0]!.bindings).toStrictEqual([
			'ada@x.test',
			'github',
			'12345',
			null,
			'ada',
		]);

		// A mail-link identity has no upstream column to go back to
		expect(tracker.history.select).toContainEqual(expect.objectContaining({
			sql: 'select * from "directus_user_identities"'
				+ ' where not "kind" = $1 order by "user" asc',
			bindings: ['mail-link'],
		}));
	});

	it('refuses a user holding two addresses', async () => {
		tracker.on.select('directus_user_emails').response([
			{ user: 'ada', address: 'ada@x.test' },
			{ user: 'ada', address: 'ada@y.test' },
		]);

		tracker.on.select('directus_user_identities').response([]);

		await expect(down(db)).rejects.toStrictEqual(new Error(
			'The user "ada" holds 2 email addresses: keep one, then revert',
		));

		expect(tracker.history.any).toStrictEqual([]);
	});

	it('refuses two accounts holding one SSO identifier', async () => {
		tracker.on.select('directus_user_emails').response([]);

		tracker.on.select('directus_user_identities').response([
			{
				user: 'ada',
				kind: 'github',
				value: '12345',
				email: null,
				auth_data: null,
			},
			{
				user: 'bob',
				kind: 'google',
				value: '12345',
				email: null,
				auth_data: null,
			},
		]);

		await expect(down(db)).rejects.toStrictEqual(new Error(
			'The users ["ada","bob"] hold the same SSO identifier: remove one of'
			+ ' these identities, then revert.',
		));

		expect(tracker.history.any).toStrictEqual([]);
	});

	it('refuses an address over 128 characters (point 13 A)', async () => {
		tracker.on.select('directus_user_emails').response([{
			user: 'ann',
			address: `${'a'.repeat(200)}@x.test`,
		}]);

		tracker.on.select('directus_user_identities').response([]);

		await expect(down(db)).rejects.toStrictEqual(new Error(
			'The users ["ann"] hold an address over 128 characters: shorten it,'
			+ ' then revert.',
		));

		expect(tracker.history.any).toStrictEqual([]);
	});
});
