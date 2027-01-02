import { ForbiddenError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';

import { beforeEach, expect, test, vi } from 'vitest';
import { Client_SQLite3 } from '../../run-ast/lib/apply-query/mock.js';
import { fetchAllowedFields } from '../../../permissions/modules/fetch-allowed-fields/fetch-allowed-fields.js';
import { fetchPolicies } from '../../../permissions/lib/fetch-policies.js';
import { fetchPermissions } from '../../../permissions/lib/fetch-permissions.js';
import type { Accountability, Permission } from '@directus/types';
import knex from 'knex';
import { parseFields } from './parse-fields.js';
import { getRelation, oneLine } from '@directus/utils';

vi.mock('../../../permissions/modules/fetch-allowed-fields/fetch-allowed-fields.js');
vi.mock('../../../permissions/lib/fetch-policies.js');
vi.mock('../../../permissions/lib/fetch-permissions.js');

const fetchAllowedFieldsMock = vi.mocked(fetchAllowedFields);

// An admin test's unconsumed mockResolvedValueOnce would feed the next test.
beforeEach(() => {
	fetchAllowedFieldsMock.mockReset();
});

const accountability = {
	admin: true,
} as Accountability;

const db = knex.default({ client: Client_SQLite3 });

const schema = new SchemaBuilder()
	.collection('articles', (c) => {
		c.field('id').id();
		c.field('title').string();
		c.field('date').dateTime();
	})
	.build();

test('parse fields without any fields', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = await parseFields(
		{ accountability, fields: [], parentCollection: 'articles', query: {} },
		{ knex: db, schema },
	);

	expect(result).toEqual([]);
});

test('parse fields with id and title', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = await parseFields(
		{ accountability, fields: ['id', 'title'], parentCollection: 'articles', query: {} },
		{ knex: db, schema },
	);

	expect(result).toEqual([
		{
			alias: false,
			fieldKey: 'id',
			name: 'id',
			type: 'field',
			whenCase: [],
		},
		{
			alias: false,
			fieldKey: 'title',
			name: 'title',
			type: 'field',
			whenCase: [],
		},
	]);
});

const schemaRelational = new SchemaBuilder()
	.collection('articles', (c) => {
		c.field('id').id();
		c.field('title').string();
		c.field('date').dateTime();
		c.field('author').m2o('users');
		c.field('links').o2m('links', 'article_id');
		c.field('tags').m2m('tags');
	})
	.collection('users', (c) => {
		c.field('id').id();
		c.field('name').string();
	})
	.build();

test('parse fields with m2o relation', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = await parseFields(
		{ accountability, fields: ['id', 'author.name'], parentCollection: 'articles', query: {} },
		{ knex: db, schema: schemaRelational },
	);

	expect(result).toEqual([
		{
			alias: false,
			fieldKey: 'id',
			name: 'id',
			type: 'field',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'name',
					name: 'name',
					type: 'field',
					whenCase: [],
				},
			],
			fieldKey: 'author',
			name: 'users',
			parentKey: 'id',
			query: {},
			relatedKey: 'id',
			relation: getRelation(schemaRelational.relations, 'articles', 'author'),
			type: 'm2o',
			whenCase: [],
		},
	]);
});

test('parse fields with o2m relation', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = await parseFields(
		{ accountability, fields: ['id', 'links.id'], parentCollection: 'articles', query: {} },
		{ knex: db, schema: schemaRelational },
	);

	expect(result).toEqual([
		{
			alias: false,
			fieldKey: 'id',
			name: 'id',
			type: 'field',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'id',
					name: 'id',
					type: 'field',
					whenCase: [],
				},
			],
			fieldKey: 'links',
			name: 'links',
			parentKey: 'id',
			query: {
				sort: ['id'],
			},
			relatedKey: 'id',
			relation: getRelation(schemaRelational.relations, 'articles', 'links'),
			type: 'o2m',
			whenCase: [],
		},
	]);
});

test('parse fields with m2m relation', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = await parseFields(
		{ accountability, fields: ['id', 'tags.tags_id.id'], parentCollection: 'articles', query: {} },
		{ knex: db, schema: schemaRelational },
	);

	expect(result).toEqual([
		{
			alias: false,
			fieldKey: 'id',
			name: 'id',
			type: 'field',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					cases: [],
					children: [
						{
							alias: false,
							fieldKey: 'id',
							name: 'id',
							type: 'field',
							whenCase: [],
						},
					],
					fieldKey: 'tags_id',
					name: 'tags',
					parentKey: 'id',
					query: {},
					relatedKey: 'id',
					relation: getRelation(schemaRelational.relations, 'articles_tags_junction', 'tags_id'),
					type: 'm2o',
					whenCase: [],
				},
			],
			fieldKey: 'tags',
			name: 'articles_tags_junction',
			parentKey: 'id',
			query: {
				sort: ['id'],
			},
			relatedKey: 'id',
			relation: getRelation(schemaRelational.relations, 'articles', 'tags'),
			type: 'o2m',
			whenCase: [],
		},
	]);
});

test('parse fields with *.*.*', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = await parseFields(
		{ accountability, fields: ['*.*.*'], parentCollection: 'articles', query: {} },
		{ knex: db, schema: schemaRelational },
	);

	expect(result).toEqual([
		{
			alias: false,
			fieldKey: 'id',
			name: 'id',
			type: 'field',
			whenCase: [],
		},
		{
			alias: false,
			fieldKey: 'title',
			name: 'title',
			type: 'field',
			whenCase: [],
		},
		{
			alias: false,
			fieldKey: 'date',
			name: 'date',
			type: 'field',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'id',
					name: 'id',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'name',
					name: 'name',
					type: 'field',
					whenCase: [],
				},
			],
			fieldKey: 'author',
			name: 'users',
			parentKey: 'id',
			query: {},
			relatedKey: 'id',
			relation: getRelation(schemaRelational.relations, 'articles', 'author'),
			type: 'm2o',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'id',
					name: 'id',
					type: 'field',
					whenCase: [],
				},
				{
					cases: [],
					children: [
						{
							alias: false,
							fieldKey: 'id',
							name: 'id',
							type: 'field',
							whenCase: [],
						},
						{
							alias: false,
							fieldKey: 'title',
							name: 'title',
							type: 'field',
							whenCase: [],
						},
						{
							alias: false,
							fieldKey: 'date',
							name: 'date',
							type: 'field',
							whenCase: [],
						},
						{
							alias: false,
							fieldKey: 'author',
							name: 'author',
							type: 'field',
							whenCase: [],
						},
						{
							cases: [],
							children: [],
							fieldKey: 'links',
							name: 'links',
							parentKey: 'id',
							query: {
								sort: ['id'],
							},
							relatedKey: 'id',
							relation: getRelation(schemaRelational.relations, 'links', 'article_id'),
							type: 'o2m',
							whenCase: [],
						},
						{
							cases: [],
							children: [],
							fieldKey: 'tags',
							name: 'articles_tags_junction',
							parentKey: 'id',
							query: {
								sort: ['id'],
							},
							relatedKey: 'id',
							relation: getRelation(schemaRelational.relations, 'articles_tags_junction', 'articles_id'),
							type: 'o2m',
							whenCase: [],
						},
					],
					fieldKey: 'article_id',
					name: 'articles',
					parentKey: 'id',
					query: {},
					relatedKey: 'id',
					relation: getRelation(schemaRelational.relations, 'links', 'article_id'),
					type: 'm2o',
					whenCase: [],
				},
			],
			fieldKey: 'links',
			name: 'links',
			parentKey: 'id',
			query: {
				sort: ['id'],
			},
			relatedKey: 'id',
			relation: getRelation(schemaRelational.relations, 'links', 'article_id'),
			type: 'o2m',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'id',
					name: 'id',
					type: 'field',
					whenCase: [],
				},
				{
					cases: [],
					children: [
						{
							alias: false,
							fieldKey: 'id',
							name: 'id',
							type: 'field',
							whenCase: [],
						},
						{
							alias: false,
							fieldKey: 'title',
							name: 'title',
							type: 'field',
							whenCase: [],
						},
						{
							alias: false,
							fieldKey: 'date',
							name: 'date',
							type: 'field',
							whenCase: [],
						},
						{
							alias: false,
							fieldKey: 'author',
							name: 'author',
							type: 'field',
							whenCase: [],
						},
						{
							cases: [],
							children: [],
							fieldKey: 'links',
							name: 'links',
							parentKey: 'id',
							query: {
								sort: ['id'],
							},
							relatedKey: 'id',
							relation: getRelation(schemaRelational.relations, 'links', 'article_id'),
							type: 'o2m',
							whenCase: [],
						},
						{
							cases: [],
							children: [],
							fieldKey: 'tags',
							name: 'articles_tags_junction',
							parentKey: 'id',
							query: {
								sort: ['id'],
							},
							relatedKey: 'id',
							relation: getRelation(schemaRelational.relations, 'articles_tags_junction', 'articles_id'),
							type: 'o2m',
							whenCase: [],
						},
					],
					fieldKey: 'articles_id',
					name: 'articles',
					parentKey: 'id',
					query: {},
					relatedKey: 'id',
					relation: getRelation(schemaRelational.relations, 'articles_tags_junction', 'articles_id'),
					type: 'm2o',
					whenCase: [],
				},
				{
					cases: [],
					children: [
						{
							alias: false,
							fieldKey: 'id',
							name: 'id',
							type: 'field',
							whenCase: [],
						},
					],
					fieldKey: 'tags_id',
					name: 'tags',
					parentKey: 'id',
					query: {},
					relatedKey: 'id',
					relation: getRelation(schemaRelational.relations, 'articles_tags_junction', 'tags_id'),
					type: 'm2o',
					whenCase: [],
				},
			],
			fieldKey: 'tags',
			name: 'articles_tags_junction',
			parentKey: 'id',
			query: {
				sort: ['id'],
			},
			relatedKey: 'id',
			relation: getRelation(schemaRelational.relations, 'articles_tags_junction', 'articles_id'),
			type: 'o2m',
			whenCase: [],
		},
	]);
});

test('parse fields with links.*.* and backlinks disabled', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = await parseFields(
		{ accountability, fields: ['links.*.*'], parentCollection: 'articles', query: { backlink: false } },
		{ knex: db, schema: schemaRelational },
	);

	expect(result).toEqual([
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'id',
					name: 'id',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'article_id',
					name: 'article_id',
					type: 'field',
					whenCase: [],
				},
			],
			fieldKey: 'links',
			name: 'links',
			parentKey: 'id',
			query: {
				sort: ['id'],
			},
			relatedKey: 'id',
			relation: getRelation(schemaRelational.relations, 'links', 'article_id'),
			type: 'o2m',
			whenCase: [],
		},
	]);
});

const schemaIdentities = new SchemaBuilder()
	.collection('directus_users', (c) => {
		c.field('id').id();
		c.field('first_name').string();
		c.field('contact_email').string();
		c.field('primary_identifier').string();
		c.field('emails').o2m('directus_user_emails', 'user');
		c.field('identities').o2m('directus_user_identities', 'user');
	})
	.collection('directus_user_emails', (c) => {
		c.field('id').id();
		c.field('user').integer();
		c.field('address').string();
		c.field('contact').boolean();
		c.field('date_created').dateTime();
	})
	.collection('directus_user_identities', (c) => {
		c.field('id').id();
		c.field('user').integer();
		c.field('kind').string();
		c.field('value').string();
		c.field('date_created').dateTime();
		c.field('auth_data').json();
	})
	.collection('notices', (c) => {
		c.field('id').id();
		c.field('recipient').m2o('directus_users');
	})
	.build();

test('contact_email reads the email rows it is computed from', async () => {
	const result = await parseFields(
		{
			accountability,
			fields: ['first_name', 'contact_email'],
			parentCollection: 'directus_users',
			query: {},
		},
		{ knex: db, schema: schemaIdentities },
	);

	expect(result).toEqual([
		{
			alias: false,
			fieldKey: 'first_name',
			name: 'first_name',
			type: 'field',
			whenCase: [],
		},
		{
			alias: false,
			fieldKey: 'contact_email',
			name: 'contact_email',
			type: 'field',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'id',
					name: 'id',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'address',
					name: 'address',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'contact',
					name: 'contact',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'date_created',
					name: 'date_created',
					type: 'field',
					whenCase: [],
				},
			],
			fieldKey: '__computed_contact_email_rows',
			name: 'directus_user_emails',
			parentKey: 'id',
			query: { sort: ['id'], limit: -1 },
			relatedKey: 'id',
			relation: getRelation(
				schemaIdentities.relations,
				'directus_users',
				'emails',
			),
			type: 'o2m',
			whenCase: [],
		},
	]);
});

test('contact_email and an aliased primary_identifier share a read', async () => {
	const result = await parseFields(
		{
			accountability,
			fields: ['contact_email', 'shown_as'],
			parentCollection: 'directus_users',
			query: { alias: { shown_as: 'primary_identifier' } },
		},
		{ knex: db, schema: schemaIdentities },
	);

	expect(result).toEqual([
		{
			alias: false,
			fieldKey: 'contact_email',
			name: 'contact_email',
			type: 'field',
			whenCase: [],
		},
		{
			alias: true,
			fieldKey: 'shown_as',
			name: 'primary_identifier',
			type: 'field',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'id',
					name: 'id',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'address',
					name: 'address',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'contact',
					name: 'contact',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'date_created',
					name: 'date_created',
					type: 'field',
					whenCase: [],
				},
			],
			fieldKey: '__computed_contact_email_rows',
			name: 'directus_user_emails',
			parentKey: 'id',
			query: { sort: ['id'], limit: -1 },
			relatedKey: 'id',
			relation: getRelation(
				schemaIdentities.relations,
				'directus_users',
				'emails',
			),
			type: 'o2m',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'id',
					name: 'id',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'kind',
					name: 'kind',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'value',
					name: 'value',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'date_created',
					name: 'date_created',
					type: 'field',
					whenCase: [],
				},
			],
			fieldKey: '__computed_primary_identity_rows',
			name: 'directus_user_identities',
			parentKey: 'id',
			query: { sort: ['id'], limit: -1 },
			relatedKey: 'id',
			relation: getRelation(
				schemaIdentities.relations,
				'directus_users',
				'identities',
			),
			type: 'o2m',
			whenCase: [],
		},
	]);
});

test('contact_email reads only the email columns allowed', async () => {
	vi.mocked(fetchPolicies).mockResolvedValue(['reader-policy']);

	fetchAllowedFieldsMock.mockImplementation(async ({ collection }) => {
		if (collection === 'directus_users') {
			return ['id', 'emails', 'contact_email'];
		}

		return ['address', 'contact', 'date_created'];
	});

	const result = await parseFields(
		{
			accountability: { admin: false } as Accountability,
			fields: ['contact_email'],
			parentCollection: 'directus_users',
			query: {},
		},
		{ knex: db, schema: schemaIdentities },
	);

	fetchAllowedFieldsMock.mockReset();

	expect(result).toEqual([
		{
			alias: false,
			fieldKey: 'contact_email',
			name: 'contact_email',
			type: 'field',
			whenCase: [],
		},
		{
			cases: [],
			children: [
				{
					alias: false,
					fieldKey: 'address',
					name: 'address',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'contact',
					name: 'contact',
					type: 'field',
					whenCase: [],
				},
				{
					alias: false,
					fieldKey: 'date_created',
					name: 'date_created',
					type: 'field',
					whenCase: [],
				},
			],
			fieldKey: '__computed_contact_email_rows',
			name: 'directus_user_emails',
			parentKey: 'id',
			query: { sort: ['address'], limit: -1 },
			relatedKey: 'id',
			relation: getRelation(
				schemaIdentities.relations,
				'directus_users',
				'emails',
			),
			type: 'o2m',
			whenCase: [],
		},
	]);
});

test(oneLine`
	primary_identifier is refused without
	the identities' value (110 B)
`, async () => {
	vi.mocked(fetchPolicies).mockResolvedValue(['reader-policy']);

	fetchAllowedFieldsMock.mockImplementation(async ({ collection }) => {
		if (collection === 'directus_users') {
			return [
				'id',
				'emails',
				'identities',
				'contact_email',
				'primary_identifier',
			];
		}

		return ['id', 'kind', 'address', 'contact', 'date_created'];
	});

	await expect(parseFields(
		{
			accountability: { admin: false } as Accountability,
			fields: ['contact_email', 'primary_identifier'],
			parentCollection: 'directus_users',
			query: {},
		},
		{ knex: db, schema: schemaIdentities },
	)).rejects.toThrow(new ForbiddenError({
		reason: 'You don\'t have permission to access field "primary_identifier"'
			+ ' in collection "directus_users" or it does not exist. Queried in'
			+ ' root.',
	}));
});

test(oneLine`
	the computed fields are refused
	when emails is unreadable (110 B)
`, async () => {
	vi.mocked(fetchPolicies).mockResolvedValue(['reader-policy']);

	fetchAllowedFieldsMock.mockImplementation(async ({ collection }) => {
		if (collection === 'directus_users') {
			return ['id', 'contact_email', 'primary_identifier'];
		}

		return ['*'];
	});

	await expect(parseFields(
		{
			accountability: { admin: false } as Accountability,
			fields: ['primary_identifier', 'contact_email'],
			parentCollection: 'directus_users',
			query: {},
		},
		{ knex: db, schema: schemaIdentities },
	)).rejects.toThrow(new ForbiddenError({
		reason: 'You don\'t have permission to access fields "primary_identifier",'
			+ ' "contact_email" in collection "directus_users" or they do not'
			+ ' exist. Queried in root.',
	}));
});

test(oneLine`
	contact_email is refused when the
	emails' order is unreadable (110 B)
`, async () => {
	vi.mocked(fetchPolicies).mockResolvedValue(['reader-policy']);

	fetchAllowedFieldsMock.mockImplementation(async ({ collection }) => {
		if (collection === 'directus_users') {
			return ['*'];
		}

		return ['id', 'address', 'contact'];
	});

	await expect(parseFields(
		{
			accountability: { admin: false } as Accountability,
			fields: ['contact_email'],
			parentCollection: 'directus_users',
			query: {},
		},
		{ knex: db, schema: schemaIdentities },
	)).rejects.toThrow(new ForbiddenError({
		reason: 'You don\'t have permission to access field "contact_email"'
			+ ' in collection "directus_users" or it does not exist. Queried in'
			+ ' root.',
	}));
});

test('a refused computed field names the path it was asked in (110 B)', async () => {
	vi.mocked(fetchPolicies).mockResolvedValue(['reader-policy']);
	vi.mocked(fetchPermissions).mockResolvedValue([{} as Permission]);

	fetchAllowedFieldsMock.mockImplementation(async ({ collection }) => {
		if (collection === 'directus_users') {
			return ['id', 'contact_email'];
		}

		return ['*'];
	});

	await expect(parseFields(
		{
			accountability: { admin: false } as Accountability,
			fields: ['id', 'recipient.contact_email'],
			parentCollection: 'notices',
			query: {},
		},
		{ knex: db, schema: schemaIdentities },
	)).rejects.toThrow(new ForbiddenError({
		reason: 'You don\'t have permission to access field "contact_email"'
			+ ' in collection "directus_users" or it does not exist. Queried in'
			+ ' "recipient".',
	}));
});

test('parse fields with a function over an o2m alias', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = await parseFields(
		{
			accountability,
			fields: ['count(links)'],
			parentCollection: 'articles',
			query: {},
		},
		{ knex: db, schema: schemaRelational },
	);

	expect(result).toEqual([
		{
			cases: [],
			fieldKey: 'count(links)',
			name: 'count(links)',
			query: {},
			relatedCollection: 'links',
			type: 'functionField',
			whenCase: [],
		},
	]);
});

test('parse fields with a function over a column name opening a paren', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = await parseFields(
		{
			accountability,
			fields: ['count((links)'],
			parentCollection: 'articles',
			query: {},
		},
		{ knex: db, schema: schemaRelational },
	);

	expect(result).toEqual([
		{
			alias: false,
			fieldKey: 'count((links)',
			name: 'count((links)',
			type: 'field',
			whenCase: [],
		},
	]);
});

test('parse fields refuses a function with nothing between parens', async () => {
	fetchAllowedFieldsMock.mockResolvedValueOnce([]);

	const result = parseFields(
		{ accountability, fields: ['count()'], parentCollection: 'articles', query: {} },
		{ knex: db, schema: schemaRelational },
	);

	await expect(result).rejects.toThrowError(expect.objectContaining({
		code: 'INVALID_QUERY',
		message: 'Invalid query. Function "count()" names no field.',
	}));
});
