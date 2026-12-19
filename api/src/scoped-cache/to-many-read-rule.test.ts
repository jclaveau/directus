import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability, Filter, Query } from '@directus/types';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fetchPermissions } from '../permissions/lib/fetch-permissions.js';
import { ItemsService } from '../services/items.js';
import { readMeta } from '../utils/read-meta.js';
import { scopedCacheFingerprintPurgedBy } from './fingerprint.js';
import { ItemScopedCacheService } from './item-scoped-cache-service.js';
import { scopedCacheChangedFields } from './mutated-rows.js';

vi.mock('../../src/database/index', () => {
	return { default: vi.fn(), getDatabaseClient: vi.fn(() => 'sqlite') };
});

vi.mock('./config.js', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('./config.js')>()),
		scopedCachePurgeEnabled: () => true,
	};
});

vi.mock('../permissions/lib/fetch-policies.js', () => {
	return { fetchPolicies: vi.fn(async () => ['reader']) };
});

vi.mock('../permissions/lib/fetch-permissions.js', () => {
	return { fetchPermissions: vi.fn() };
});

const schema = new SchemaBuilder()
	.collection('project', (c) => {
		c.field('id').id();
		c.field('org').string();
		c.field('articles').o2m('article', 'project');
	})
	.collection('article', (c) => {
		c.field('id').id();
		c.field('title').string();
		c.field('owner').string();
		c.field('project').m2o('project');
		c.field('links').o2m('link', 'article');
	})
	.collection('link', (c) => {
		c.field('id').id();
		c.field('name').string();
		c.field('status').string();
		c.field('article').m2o('article');
		c.field('project').m2o('project');
		c.field('notes').o2m('note', 'link');
	})
	.collection('note', (c) => {
		c.field('id').id();
		c.field('text').string();
		c.field('link').m2o('link');
	})
	.build();

schema.collections['project']!.scopedCacheFields = ['org'];
schema.collections['article']!.scopedCacheFields = ['owner', 'project'];
schema.collections['link']!.scopedCacheFields = ['name', 'status', 'article'];
schema.collections['note']!.scopedCacheFields = ['text', 'link'];

type TableName = 'article' | 'link' | 'note' | 'project';

type ReadScenario = {
	rows: Partial<Record<TableName, Record<string, unknown>[]>>;
	rules: [collection: TableName, rule: Filter][];
	read: [collection: TableName, query: Query];
	update: [collection: TableName, id: number, change: Record<string, unknown>];
};

describe('a cached read through an o2m under a read rule', () => {
	let database: Knex;

	beforeEach(async () => {
		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema
			.createTable('project', (table) => {
				table.integer('id');
				table.string('org');
			})
			.createTable('article', (table) => {
				table.integer('id');
				table.string('title');
				table.string('owner');
				table.integer('project');
			})
			.createTable('link', (table) => {
				table.integer('id');
				table.string('name');
				table.string('status');
				table.integer('article');
				table.integer('project');
			})
			.createTable('note', (table) => {
				table.integer('id');
				table.string('text');
				table.integer('link');
			});
	});

	afterEach(async () => {
		await database.destroy();
	});

	async function readAroundUpdate({ rows, rules, read, update }: ReadScenario) {
		for (const [tableName, tableRows] of Object.entries(rows)) {
			await database(tableName).insert(tableRows);
		}

		vi.mocked(fetchPermissions).mockImplementation(async () => {
			return rules.map(([collection, rule]) => {
				return {
					policy: 'reader',
					collection,
					action: 'read',
					permissions: structuredClone(rule),
					validation: null,
					presets: null,
					fields: ['*'],
				};
			});
		});

		const [readCollection, query] = read;

		const readRows = () => {
			return new ItemsService(readCollection, {
				knex: database,
				schema,
				accountability: {
					user: 'reader',
					role: null,
					roles: [],
					admin: false,
					app: false,
					ip: null,
				} as Accountability,
			}).readByQuery(structuredClone(query), { emitEvents: false });
		};

		const before = await readRows();
		const fingerprints = readMeta(before)?.scopedCacheFingerprints ?? [];
		const [collection, id, change] = update;

		const scopedCache = new ItemScopedCacheService(
			collection,
			schema,
			database,
			null,
			null,
		);

		const rowsBefore = (await scopedCache.snapshot([id])).rows;

		await database(collection)
			.where({ id })
			.update(change);

		const rowsAfter = (await scopedCache.snapshot([id])).rows;

		return {
			before: [...before],
			after: [...await readRows()],
			isPurged: fingerprints.some((fingerprint) => {
				return fingerprint.collection === collection
					&& scopedCacheFingerprintPurgedBy(
						fingerprint,
						[...rowsBefore, ...rowsAfter].map((row) => row.fingerprint),
						scopedCacheChangedFields(rowsBefore, rowsAfter),
					);
			}),
		};
	}

	test('is purged by a link turned readable when it sorts by it', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1 }, { id: 2 }],
				link: [
					{ id: 1, article: 1, name: 'b', status: 'open' },
					{ id: 2, article: 2, name: 'c', status: 'closed' },
				],
			},
			rules: [['article', {}], ['link', { status: { _eq: 'open' } }]],
			read: ['article', { fields: ['id'], sort: ['-links.name'] }],
			update: ['link', 2, { status: 'open' }],
		})).toEqual({
			before: [{ id: 1 }, { id: 2 }],
			after: [{ id: 2 }, { id: 1 }],
			isPurged: true,
		});
	});

	test('is purged by a link turned readable under a `_null`', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1 }, { id: 2 }],
				link: [
					{ id: 1, article: 1, status: 'open' },
					{ id: 2, article: 2, status: 'closed' },
				],
			},
			rules: [['article', {}], ['link', { status: { _eq: 'open' } }]],
			read: [
				'article',
				{ fields: ['id'], filter: { links: { id: { _null: true } } } as Filter },
			],
			update: ['link', 2, { status: 'open' }],
		})).toEqual({
			before: [{ id: 2 }],
			after: [],
			isPurged: true,
		});
	});

	test('is purged by a link matching one branch of an `_or`', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1, owner: 'a' }, { id: 2, owner: 'b' }],
				link: [{ id: 2, article: 2, name: 'x', status: 'closed' }],
			},
			rules: [['article', {}], ['link', { status: { _eq: 'open' } }]],
			read: [
				'article',
				{
					fields: ['id'],
					filter: {
						_or: [{ owner: { _eq: 'a' } }, { links: { name: { _eq: 'x' } } }],
					} as Filter,
				},
			],
			update: ['link', 2, { status: 'open' }],
		})).toEqual({
			before: [{ id: 1 }],
			after: [{ id: 1 }, { id: 2 }],
			isPurged: true,
		});
	});

	test('is purged by an article no readable link names, in an `_or`', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1, owner: 'a' }, { id: 2, owner: 'b' }],
				link: [{ id: 2, article: 2, name: 'x', status: 'closed' }],
			},
			rules: [
				['article', {}],
				['link', { article: { owner: { _eq: 'c' } } } as Filter],
			],
			read: [
				'article',
				{
					fields: ['id'],
					filter: {
						_or: [{ owner: { _eq: 'a' } }, { links: { name: { _eq: 'x' } } }],
					} as Filter,
				},
			],
			update: ['article', 2, { owner: 'a' }],
		})).toEqual({
			before: [{ id: 1 }],
			after: [{ id: 1 }, { id: 2 }],
			isPurged: true,
		});
	});

	test('is purged by an article sorted with no readable link', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1, title: 'old', owner: 'b' }],
				link: [{ id: 1, article: 1, name: 'x' }],
			},
			rules: [
				['article', {}],
				['link', { article: { owner: { _eq: 'c' } } } as Filter],
			],
			read: ['article', { fields: ['title'], sort: ['links.name'] }],
			update: ['article', 1, { title: 'new' }],
		})).toEqual({
			before: [{ title: 'old' }],
			after: [{ title: 'new' }],
			isPurged: true,
		});
	});

	test('is purged by a link filtered beside a `_some`', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1 }],
				link: [
					{ id: 1, article: 1, name: 'x', status: 'open' },
					{ id: 2, article: 1, name: 'y', status: 'closed' },
				],
			},
			rules: [['article', {}], ['link', { status: { _eq: 'open' } }]],
			read: [
				'article',
				{
					fields: ['id'],
					filter: {
						links: { _some: { name: { _eq: 'x' } }, name: { _eq: 'y' } },
					} as Filter,
				},
			],
			update: ['link', 2, { status: 'open' }],
		})).toEqual({
			before: [],
			after: [{ id: 1 }],
			isPurged: true,
		});
	});

	test('is purged by an article the filter reads past the root rule', async () => {
		expect(await readAroundUpdate({
			rows: {
				project: [{ id: 1 }],
				article: [
					{ id: 1, project: 1, owner: 'b', title: 'rule' },
					{ id: 2, owner: 'c' },
				],
			},
			rules: [
				[
					'project',
					{
						articles: { owner: { _eq: 'b' }, title: { _eq: 'rule' } },
					} as Filter,
				],
				['article', {}],
			],
			read: [
				'project',
				{
					fields: ['id'],
					filter: {
						articles: { id: { _eq: 2 }, owner: { _eq: 'c' } },
					} as Filter,
				},
			],
			update: ['article', 2, { project: 1 }],
		})).toEqual({
			before: [],
			after: [{ id: 1 }],
			isPurged: true,
		});
	});

	test('is purged by an article a link rule finds with `_null`', async () => {
		expect(await readAroundUpdate({
			rows: {
				project: [{ id: 1 }, { id: 2 }],
				article: [{ id: 1 }, { id: 2 }, { id: 3, project: 2 }],
				link: [
					{ id: 1, article: 1, name: 'b', project: 1 },
					{ id: 2, article: 2, name: 'c', project: 2 },
				],
			},
			rules: [
				['project', {}],
				['article', {}],
				['link', { project: { articles: { _null: true } } } as Filter],
			],
			read: ['article', { fields: ['id'], sort: ['-links.name', 'id'] }],
			update: ['article', 3, { project: 1 }],
		})).toEqual({
			before: [{ id: 1 }, { id: 2 }, { id: 3 }],
			after: [{ id: 2 }, { id: 1 }, { id: 3 }],
			isPurged: true,
		});
	});

	test('is purged by the project a link rule goes through', async () => {
		expect(await readAroundUpdate({
			rows: {
				project: [{ id: 1, org: 'b' }],
				article: [{ id: 1 }],
				link: [{ id: 1, article: 1, name: 'x', project: 1 }],
			},
			rules: [
				['project', {}],
				['article', {}],
				['link', { project: { org: { _eq: 'a' } } } as Filter],
			],
			read: [
				'article',
				{ fields: ['id'], filter: { links: { name: { _eq: 'x' } } } as Filter },
			],
			update: ['project', 1, { org: 'a' }],
		})).toEqual({
			before: [],
			after: [{ id: 1 }],
			isPurged: true,
		});
	});

	test('is purged by a note turned readable two o2m away', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1 }],
				link: [{ id: 1, article: 1, status: 'open' }],
				note: [{ id: 1, link: 1, text: 'hidden' }],
			},
			rules: [
				['article', {}],
				['link', { status: { _eq: 'open' } }],
				['note', { text: { _eq: 'shown' } }],
			],
			read: [
				'article',
				{
					fields: ['id'],
					filter: { links: { notes: { id: { _eq: 1 } } } } as Filter,
				},
			],
			update: ['note', 1, { text: 'shown' }],
		})).toEqual({
			before: [],
			after: [{ id: 1 }],
			isPurged: true,
		});
	});

	test('is purged by a link a `_none` reads under an empty rule', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1 }],
				link: [{ id: 1, article: 1, name: 'x', status: 'closed' }],
			},
			rules: [
				['article', {}],
				['link', {}],
				['link', { status: { _eq: 'open' } }],
			],
			read: [
				'article',
				{
					fields: ['id'],
					filter: { links: { _none: { id: { _neq: 2 } } } } as Filter,
				},
			],
			update: ['link', 1, { article: null }],
		})).toEqual({
			before: [],
			after: [{ id: 1 }],
			isPurged: true,
		});
	});

	test('is purged by a link a count reads under an empty rule', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1 }],
				link: [
					{ id: 1, article: 1, name: 'rule', status: 'open' },
					{ id: 2, article: 1, name: 'other', status: 'closed' },
				],
			},
			rules: [
				['article', { links: { name: { _eq: 'rule' } } } as Filter],
				['link', {}],
				['link', { status: { _eq: 'open' } }],
			],
			read: ['article', { fields: ['id', 'count(links)'] }],
			update: ['link', 2, { article: null }],
		})).toEqual({
			before: [{ id: 1, links_count: 2 }],
			after: [{ id: 1, links_count: 1 }],
			isPurged: true,
		});
	});

	test('is purged by any link when the count has no rule', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1 }],
				link: [
					{ id: 1, article: 1, name: 'rule' },
					{ id: 2, article: 1, name: 'other' },
				],
			},
			rules: [
				['article', { links: { name: { _eq: 'rule' } } } as Filter],
				['link', {}],
			],
			read: ['article', { fields: ['id', 'count(links)'] }],
			update: ['link', 2, { article: null }],
		})).toEqual({
			before: [{ id: 1, links_count: 2 }],
			after: [{ id: 1, links_count: 1 }],
			isPurged: true,
		});
	});

	test('is kept by a link of another name than the one filtered', async () => {
		expect(await readAroundUpdate({
			rows: {
				article: [{ id: 1 }],
				link: [{ id: 1, article: 1, name: 'z', status: 'open' }],
			},
			rules: [['article', {}], ['link', { status: { _eq: 'open' } }]],
			read: [
				'article',
				{ fields: ['id'], filter: { links: { name: { _eq: 'x' } } } as Filter },
			],
			update: ['link', 1, { name: 'w' }],
		})).toEqual({
			before: [],
			after: [],
			isPurged: false,
		});
	});
});
