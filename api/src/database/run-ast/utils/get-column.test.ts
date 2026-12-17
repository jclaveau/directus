import { SchemaBuilder } from '@directus/schema-builder';
import knex from 'knex';
import { expect, test, vi } from 'vitest';
import { Client_SQLite3 } from '../lib/apply-query/mock.js';
import { getColumn } from './get-column.js';

const aliasFn = vi.fn<() => string>();

test('column for simple field', async () => {
	const schema = new SchemaBuilder()
		.collection('articles', (c) => {
			c.field('id').id();
		})
		.build();

	const db = knex.default({ client: Client_SQLite3 });

	const rawQuery = getColumn(db, 'articles', 'id', undefined, schema, {
		generateAlias: aliasFn,
	}).toSQL();

	expect(rawQuery.sql).toEqual(`"articles"."id"`);
	expect(rawQuery.bindings).toEqual([]);
});

test('column for alias', async () => {
	const schema = new SchemaBuilder()
		.collection('articles', (c) => {
			c.field('id').id();
		})
		.build();

	const db = knex.default({ client: Client_SQLite3 });

	const rawQuery = getColumn(db, 'articles', 'id', 'alias', schema, {
		generateAlias: aliasFn,
	}).toSQL();

	expect(rawQuery.sql).toEqual(`"articles"."id" as "alias"`);
	expect(rawQuery.bindings).toEqual([]);
});

test('column for count function', async () => {
	const schema = new SchemaBuilder()
		.collection('articles', (c) => {
			c.field('id').id();
			c.field('links').o2m('links', 'article_id');
		})
		.build();

	const db = knex.default({ client: Client_SQLite3 });
	aliasFn.mockReturnValueOnce('alias');

	const rawQuery = getColumn(db, 'articles', 'count(links)', undefined, schema, {
		generateAlias: aliasFn,
	}).toSQL();

	expect(rawQuery.sql).toEqual(
		`(select count(*) from "links" as "alias" where "alias"."article_id" = "articles"."id") AS "links_count"`,
	);

	expect(rawQuery.bindings).toEqual([]);
});

test('column for date function', async () => {
	const schema = new SchemaBuilder()
		.collection('articles', (c) => {
			c.field('id').id();
			c.field('created').date();
		})
		.build();

	const db = knex.default({ client: Client_SQLite3 });

	const rawQuery = getColumn(db, 'articles', 'day(created)', undefined, schema, {
		generateAlias: aliasFn,
	}).toSQL();

	expect(rawQuery.sql).toEqual(
		`CAST(strftime('%d', "articles"."created" / 1000, 'unixepoch', 'localtime') AS INTEGER) AS "created_day"`,
	);

	expect(rawQuery.bindings).toEqual([]);
});

test('column for invalid function', async () => {
	const schema = new SchemaBuilder()
		.collection('articles', (c) => {
			c.field('id').id();
			c.field('created').date();
		})
		.build();

	const db = knex.default({ client: Client_SQLite3 });

	expect(() => {
		getColumn(db, 'articles', 'invalid(created)', undefined, schema, {
			generateAlias: aliasFn,
		}).toSQL();
	}).toThrowError(`Invalid query. Invalid function specified "invalid".`);
});

test('column for a function with nothing between parens', async () => {
	const schema = new SchemaBuilder()
		.collection('articles', (c) => {
			c.field('id').id();
		})
		.build();

	const db = knex.default({ client: Client_SQLite3 });

	expect(() => {
		getColumn(db, 'articles', 'count()', false, schema, {
			generateAlias: aliasFn,
		});
	}).toThrowError(expect.objectContaining({
		code: 'INVALID_QUERY',
		message: 'Invalid query. Function "count()" names no field.',
	}));
});
