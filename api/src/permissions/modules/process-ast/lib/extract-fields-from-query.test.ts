import { InvalidQueryError } from '@directus/errors';
import type { DeepPartial, Query, SchemaOverview } from '@directus/types';
import { expect, test } from 'vitest';
import { extractFieldsFromQuery } from './extract-fields-from-query.js';

test('Appends paths used in query to FieldMap', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	const query: Query = {
		filter: {
			author: {
				_eq: 1,
			},
		},
		sort: ['id'],
	};

	const schema: DeepPartial<SchemaOverview> = { relations: [] };

	extractFieldsFromQuery('test-collection', query, fieldMap, schema as SchemaOverview);

	expect(fieldMap.read).toEqual(new Map([['', { collection: 'test-collection', fields: new Set(['author', 'id']) }]]));
});

test('Appends nested paths based on m2o relational information', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	const query: Query = {
		filter: {
			author: {
				name: {
					_eq: 'Rijk',
				},
			},
		},
		sort: ['id'],
	};

	const schema: DeepPartial<SchemaOverview> = {
		relations: [
			{
				collection: 'test-collection',
				field: 'author',
				related_collection: 'test-collection-authors',
			},
		],
	};

	extractFieldsFromQuery('test-collection', query, fieldMap, schema as SchemaOverview);

	expect(fieldMap.read).toEqual(
		new Map([
			['', { collection: 'test-collection', fields: new Set(['author', 'id']) }],
			['author', { collection: 'test-collection-authors', fields: new Set(['name']) }],
		]),
	);
});

test('Appends nested paths based on o2m relational information', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	const query: Query = {
		filter: {
			categories: {
				_some: {
					name: {
						_eq: 'recipe',
					},
				},
			},
		},
		sort: ['id'],
	};

	const schema: DeepPartial<SchemaOverview> = {
		relations: [
			{
				collection: 'test-collection-categories',
				field: 'article',
				related_collection: 'test-collection',
				meta: {
					one_field: 'categories',
				},
			},
		],
	};

	extractFieldsFromQuery('test-collection', query, fieldMap, schema as SchemaOverview);

	expect(fieldMap.read).toEqual(
		new Map([
			['', { collection: 'test-collection', fields: new Set(['categories', 'id']) }],
			['categories', { collection: 'test-collection-categories', fields: new Set(['name']) }],
		]),
	);
});

test('Appends nested paths based on collection scope in a2o filter', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	const query: Query = {
		filter: {
			'item:headings': {
				title: {
					_eq: 'Hello World',
				},
			},
		},
	};

	const schema: DeepPartial<SchemaOverview> = {
		relations: [],
	};

	extractFieldsFromQuery('test-collection', query, fieldMap, schema as SchemaOverview);

	expect(fieldMap.read).toEqual(
		new Map([
			['', { collection: 'test-collection', fields: new Set(['item']) }],
			['item:headings', { collection: 'headings', fields: new Set(['title']) }],
		]),
	);
});

test('All together now', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	const query: Query = {
		filter: {
			_or: [
				{
					'item:headings': {
						categories: {
							_some: {
								created_by: {
									name: {
										_eq: 'Rijk',
									},
								},
							},
						},
					},
				},
				{
					'item:headings': {
						status: {
							_eq: 'published',
						},
					},
				},
			],
		},
	};

	const schema: DeepPartial<SchemaOverview> = {
		relations: [
			{
				collection: 'categories',
				field: 'heading',
				related_collection: 'headings',
				meta: {
					one_field: 'categories',
				},
			},
			{
				collection: 'categories',
				field: 'created_by',
				related_collection: 'authors',
			},
		],
	};

	extractFieldsFromQuery('test-collection', query, fieldMap, schema as SchemaOverview);

	expect(fieldMap.read).toEqual(
		new Map([
			['', { collection: 'test-collection', fields: new Set(['item']) }],
			['item:headings', { collection: 'headings', fields: new Set(['categories', 'status']) }],
			['item:headings.categories', { collection: 'categories', fields: new Set(['created_by']) }],
			['item:headings.categories.created_by', { collection: 'authors', fields: new Set(['name']) }],
		]),
	);
});

test('Refuses a filter on a field of directus_users computed after the read', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	expect(() => {
		extractFieldsFromQuery(
			'directus_users',
			{ filter: { primary_email: { _eq: 'ada@example.com' } } },
			fieldMap,
			{ relations: [] } as unknown as SchemaOverview,
		);
	}).toThrow(new InvalidQueryError({
		reason: '"primary_email" of "directus_users" is computed after the'
			+ ' read, so it can\'t be filtered, sorted, grouped or aggregated',
	}));
});

test('Refuses a sort on a field of directus_users computed after the read', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	expect(() => {
		extractFieldsFromQuery(
			'directus_users',
			{ sort: ['-primary_identifier'] },
			fieldMap,
			{ relations: [] } as unknown as SchemaOverview,
		);
	}).toThrow(new InvalidQueryError({
		reason: '"primary_identifier" of "directus_users" is computed after'
			+ ' the read, so it can\'t be filtered, sorted, grouped or aggregated',
	}));
});

test('Refuses a group on a field of directus_users computed after the read', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	expect(() => {
		extractFieldsFromQuery(
			'directus_users',
			{ group: ['primary_email'], aggregate: { count: ['primary_identifier'] } },
			fieldMap,
			{ relations: [] } as unknown as SchemaOverview,
		);
	}).toThrow(new InvalidQueryError({
		reason: '"primary_identifier" of "directus_users" is computed after'
			+ ' the read, so it can\'t be filtered, sorted, grouped or aggregated',
	}));
});

test('Refuses a filter on a computed field of directus_users via an m2o', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	expect(() => {
		extractFieldsFromQuery(
			'articles',
			{ filter: { user_created: { primary_email: { _null: true } } } },
			fieldMap,
			{
				relations: [
					{
						collection: 'articles',
						field: 'user_created',
						related_collection: 'directus_users',
					},
				],
			} as unknown as SchemaOverview,
		);
	}).toThrow(new InvalidQueryError({
		reason: '"primary_email" of "directus_users" is computed after the'
			+ ' read, so it can\'t be filtered, sorted, grouped or aggregated',
	}));
});

test('Reads a field named primary_email outside directus_users', () => {
	const fieldMap = { read: new Map(), other: new Map() };

	extractFieldsFromQuery(
		'contacts',
		{ filter: { primary_email: { _eq: 'ada@example.com' } } },
		fieldMap,
		{ relations: [] } as unknown as SchemaOverview,
	);

	expect(fieldMap.read).toEqual(
		new Map([['', { collection: 'contacts', fields: new Set(['primary_email']) }]]),
	);
});
