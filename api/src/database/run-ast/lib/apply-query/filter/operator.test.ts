import { InvalidQueryError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import knex from 'knex';
import { expect, test, vi } from 'vitest';
import { Client_SQLite3 } from '../mock.js';
import { applyOperator } from './operator.js';

let aliasCount = 0;

const aliasFn = vi.fn(() => {
	return 'alias' + aliasCount++;
});

for (const { field, operator, value, sql, bindings } of [
	{
		field: 'articles.title',
		operator: '_eq',
		value: 1,
		sql: `select * where "articles"."title" = ?`,
		bindings: [1],
	},
	{
		field: 'articles.title',
		operator: '_eq',
		value: null,
		sql: `select * where "articles"."title" is null`,
		bindings: [],
	},
	{
		field: 'articles.title',
		operator: '_null',
		value: true,
		sql: `select * where "articles"."title" is null`,
		bindings: [],
	},
	{
		field: 'articles.title',
		operator: '_nnull',
		value: false,
		sql: `select * where "articles"."title" is null`,
		bindings: [],
	},
	{
		field: 'articles.title',
		operator: '_empty',
		value: true,
		sql: `select * where ("articles"."title" is null or "articles"."title" = ?)`,
		bindings: [''],
	},
	{
		field: 'articles.count(links)',
		operator: '_eq',
		value: '123',
		sql: `select * where (select count(*) from "links" as "alias0" where "alias0"."article_id" = "articles"."id") = ?`,
		bindings: [123],
	},
	{
		field: 'articles.title',
		operator: '_in',
		value: '123,abc,wow111',
		sql: `select * where "articles"."title" in (?, ?, ?)`,
		bindings: ['123', 'abc', 'wow111'],
	},
	{
		field: 'articles.likes',
		operator: '_eq',
		value: '123',
		sql: `select * where "articles"."likes" = ?`,
		bindings: [123],
	},
	{
		field: 'articles.likes',
		operator: '_eq',
		value: ['123', '546'],
		sql: `select * where "articles"."likes" = ?`,
		bindings: [[123, 546]],
	},
	{
		field: 'articles.likes',
		operator: '_eq',
		value: [undefined],
		sql: `select * where "articles"."likes" = ?`,
		bindings: [[]],
	},
]) {
	test(`applyOperator on ${field} ${operator} ${value}`, async () => {
		const schema = new SchemaBuilder()
			.collection('articles', (c) => {
				c.field('id').id();
				c.field('title').string();
				c.field('likes').integer();
				c.field('links').o2m('links', 'article_id');
			})
			.build();

		const db = knex.default({ client: Client_SQLite3 });
		const queryBuilder = db.queryBuilder();
		aliasCount = 0;

		applyOperator(
			db,
			queryBuilder,
			schema,
			field,
			operator,
			value,
			aliasFn,
		);

		const rawQuery = queryBuilder.toSQL();

		expect(rawQuery.sql).toEqual(sql);
		expect(rawQuery.bindings).toEqual(bindings);
	});
}

for (const { field, operator, value, bindings } of [
	{
		field: 'articles.published',
		operator: '_gt',
		value: '$NOW(-1 day)',
		bindings: ['1632345105992'],
	},
	{
		field: 'articles.published',
		operator: '_between',
		value: ['$NOW(-1 day)', '$NOW'],
		bindings: ['1632345105992', '1632431505992'],
	},
	{
		field: 'articles.title',
		operator: '_eq',
		value: '$NOW',
		bindings: ['$NOW'],
	},
]) {
	test(`applyOperator reads ${JSON.stringify(value)} on ${field}`, () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(1632431505992));

		const schema = new SchemaBuilder()
			.collection('articles', (c) => {
				c.field('id').id();
				c.field('title').string();
				c.field('published').dateTime();
			})
			.build();

		const db = knex.default({ client: Client_SQLite3 });
		const queryBuilder = db.queryBuilder();

		applyOperator(db, queryBuilder, schema, field, operator, value, aliasFn);

		vi.useRealTimers();

		expect(queryBuilder.toSQL().bindings).toEqual(bindings);
	});
}

test('applyOperator refuses a $NOW adjustment it cannot read', () => {
	const db = knex.default({ client: Client_SQLite3 });

	expect(() => {
		applyOperator(
			db,
			db.queryBuilder(),
			new SchemaBuilder()
				.collection('articles', (c) => {
					c.field('id').id();
					c.field('published').dateTime();
				})
				.build(),
			'articles.published',
			'_gt',
			'$NOW(-1 dya)',
			aliasFn,
		);
	}).toThrowError(new InvalidQueryError({
		reason: '"$NOW(-1 dya)" holds no date adjustment',
	}));
});
