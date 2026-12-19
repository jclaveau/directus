import { SchemaBuilder } from '@directus/schema-builder';
import type { Filter, Permission } from '@directus/types';
import knex from 'knex';
import { expect, test } from 'vitest';
import { createAliasGenerator } from '../create-alias-generator.js';
import applyQuery from '../index.js';
import { Client_SQLite3 } from '../mock.js';

const schema = new SchemaBuilder()
	.collection('article', (c) => {
		c.field('id').id();
		c.field('links').o2m('link', 'article');
	})
	.collection('link', (c) => {
		c.field('id').id();
		c.field('name').string();
		c.field('status').string();
		c.field('article').m2o('article');
		c.field('notes').o2m('note', 'link');
	})
	.collection('note', (c) => {
		c.field('id').id();
		c.field('text').string();
		c.field('link').m2o('link');
	})
	.collection('mark', (c) => {
		c.field('id').id();
		c.field('item').a2o(['page']);
	})
	.collection('page', (c) => {
		c.field('id').id();
	})
	.build();

function readPermission(collection: string, rule: Filter | null): Permission {
	return {
		id: 1,
		policy: 'reader',
		collection,
		action: 'read',
		permissions: rule,
		validation: null,
		presets: null,
		fields: ['*'],
	};
}

function compileArticles(
	query: { filter?: Filter; sort?: string[] },
	permissions: Permission[],
	cases: Filter[] = [],
) {
	const db = knex.default({ client: Client_SQLite3 });
	const dbQuery = db.select('article.id').from('article');

	applyQuery(
		db,
		'article',
		dbQuery,
		query,
		schema,
		cases,
		permissions,
		createAliasGenerator(),
	);

	const { sql, bindings } = dbQuery.toSQL();

	return { sql, bindings };
}

test('a filter through an o2m joins only the links the rule lets read', () => {
	expect(compileArticles(
		{ filter: { links: { name: { _starts_with: 's' } } } as Filter },
		[readPermission('link', { status: { _eq: 'public' } })],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'left join "link" as "__alias_1" on "article"."id" = "__alias_1"."article" '
			+ 'and "__alias_1"."id" in (select "link"."id" from "link" '
			+ 'where ("link"."status" = ?)) '
			+ 'where "__alias_1"."name" like ?',
		bindings: ['public', 's%'],
	});
});

test('a sort through an o2m joins only the links the rule lets read', () => {
	expect(compileArticles(
		{ sort: ['links.name'] },
		[readPermission('link', { status: { _eq: 'public' } })],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'left join "link" as "__alias_1" on "article"."id" = "__alias_1"."article" '
			+ 'and "__alias_1"."id" in (select "link"."id" from "link" '
			+ 'where ("link"."status" = ?)) '
			+ 'order by "__alias_1"."name" asc',
		bindings: ['public'],
	});
});

test('an article rule through links reads every link, the filter its own', () => {
	const articleRule = { links: { status: { _eq: 'secret' } } } as Filter;

	expect(compileArticles(
		{ filter: { links: { name: { _eq: 'a' } } } as Filter },
		[
			readPermission('article', articleRule),
			readPermission('link', { status: { _eq: 'public' } }),
		],
		[articleRule],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'left join "link" as "__alias_1" on "article"."id" = "__alias_1"."article" '
			+ 'and "__alias_1"."id" in (select "link"."id" from "link" '
			+ 'where ("link"."status" = ?)) '
			+ 'left join "link" as "__alias_2" on "article"."id" = "__alias_2"."article" '
			+ 'where "__alias_1"."name" = ? and ("__alias_2"."status" = ?)',
		bindings: ['public', 'a', 'secret'],
	});
});

test('a link rule with no condition adds nothing to the join', () => {
	expect(compileArticles(
		{ filter: { links: { name: { _eq: 'a' } } } as Filter },
		[readPermission('link', {})],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'left join "link" as "__alias_1" on "article"."id" = "__alias_1"."article" '
			+ 'where "__alias_1"."name" = ?',
		bindings: ['a'],
	});
});

test('a link rule with no condition wins over one that has some', () => {
	expect(compileArticles(
		{ filter: { links: { name: { _eq: 'a' } } } as Filter },
		[
			readPermission('link', { status: { _eq: 'public' } }),
			readPermission('link', null),
		],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'left join "link" as "__alias_1" on "article"."id" = "__alias_1"."article" '
			+ 'where "__alias_1"."name" = ?',
		bindings: ['a'],
	});
});

test('a read with no permissions, as an admin has, adds nothing to the join', () => {
	expect(compileArticles(
		{ filter: { links: { name: { _eq: 'a' } } } as Filter },
		[],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'left join "link" as "__alias_1" on "article"."id" = "__alias_1"."article" '
			+ 'where "__alias_1"."name" = ?',
		bindings: ['a'],
	});
});

test('permissions that read no link join none', () => {
	expect(compileArticles(
		{ sort: ['links.name'] },
		[readPermission('article', {})],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'left join "link" as "__alias_1" on "article"."id" = "__alias_1"."article" '
			+ 'and 1 = 0 '
			+ 'order by "__alias_1"."name" asc',
		bindings: [],
	});
});

test('each o2m on the way joins under the rule of its own collection', () => {
	expect(compileArticles(
		{ filter: { links: { notes: { text: { _eq: 'a' } } } } as Filter },
		[
			readPermission('link', { status: { _eq: 'public' } }),
			readPermission('note', { text: { _neq: 'hidden' } }),
		],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'left join "link" as "__alias_1" on "article"."id" = "__alias_1"."article" '
			+ 'and "__alias_1"."id" in '
			+ '(select "link"."id" from "link" where ("link"."status" = ?)) '
			+ 'left join "note" as "__alias_2" on "__alias_1"."id" = "__alias_2"."link" '
			+ 'and "__alias_2"."id" in '
			+ '(select "note"."id" from "note" where (not "note"."text" = ?)) '
			+ 'where "__alias_2"."text" = ?',
		bindings: ['public', 'hidden', 'a'],
	});
});

test('a link rule through an o2m of its own reads every note', () => {
	expect(compileArticles(
		{ filter: { links: { name: { _eq: 'a' } } } as Filter },
		[
			readPermission('link', { notes: { text: { _eq: 'b' } } } as Filter),
			readPermission('note', { text: { _neq: 'hidden' } }),
		],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'left join "link" as "__alias_1" on "article"."id" = "__alias_1"."article" '
			+ 'and "__alias_1"."id" in (select "link"."id" from "link" '
			+ 'left join "note" as "__alias_2" on "link"."id" = "__alias_2"."link" '
			+ 'where ("__alias_2"."text" = ?)) '
			+ 'where "__alias_1"."name" = ?',
		bindings: ['b', 'a'],
	});
});

test('a `_none` joins no link, and reads only those the rule lets read', () => {
	expect(compileArticles(
		{ filter: { links: { _none: { name: { _eq: 'a' } } } } as Filter },
		[readPermission('link', { status: { _eq: 'public' } })],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'where "article"."id" not in '
			+ '(select "link"."article" as "article" from "link" '
			+ 'where "link"."article" is not null and "link"."name" = ? '
			+ 'and ("link"."status" = ?))',
		bindings: ['a', 'public'],
	});
});

test('a filter inside a `_some` joins notes under their rule', () => {
	expect(compileArticles(
		{ filter: { links: { _some: { notes: { text: { _eq: 'a' } } } } } as Filter },
		[
			readPermission('link', {}),
			readPermission('note', { text: { _neq: 'hidden' } }),
		],
	)).toEqual({
		sql: 'select "article"."id" from "article" '
			+ 'where "article"."id" in '
			+ '(select "link"."article" as "article" from "link" '
			+ 'left join "note" as "__alias_1" on "link"."id" = "__alias_1"."link" '
			+ 'and "__alias_1"."id" in '
			+ '(select "note"."id" from "note" where (not "note"."text" = ?)) '
			+ 'where "link"."article" is not null and "__alias_1"."text" = ?)',
		bindings: ['hidden', 'a'],
	});
});

test('a filter through an o2a joins only the marks the rule lets read', () => {
	const db = knex.default({ client: Client_SQLite3 });
	const dbQuery = db.select('page.id').from('page');

	applyQuery(
		db,
		'page',
		dbQuery,
		{
			filter: {
				'$FOLLOW(mark,item,collection)': { id: { _eq: 1 } },
			} as Filter,
		},
		schema,
		[],
		[readPermission('mark', { id: { _neq: 2 } })],
		createAliasGenerator(),
	);

	expect(dbQuery.toSQL().sql).toEqual(
		'select "page"."id" from "page" '
			+ 'left join "mark" as "__alias_1" on "__alias_1"."collection" = ? '
			+ 'and "__alias_1"."item" = CAST("page"."id" AS CHAR(255)) '
			+ 'and "__alias_1"."id" in '
			+ '(select "mark"."id" from "mark" where (not "mark"."id" = ?)) '
			+ 'where "__alias_1"."id" = ?',
	);
});
