import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability } from '@directus/types';
import knex, { type Knex } from 'knex';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ImportService } from './import-export.js';
import { UserEmailsService } from './user-emails.js';

vi.mock('../../src/database/index', () => {
	return {
		default: vi.fn(),
		getDatabaseForAccountability: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('sqlite'),
	};
});

vi.mock('../cache.js', () => {
	return {
		getCache: vi.fn().mockReturnValue({
			cache: null,
			systemCache: null,
			localSchemaCache: null,
			lockCache: null,
		}),
		getCacheValue: vi.fn(),
		setCacheValue: vi.fn(),
		clearSystemCache: vi.fn(),
	};
});

// The real one loads the app
vi.mock('../auth.js', () => {
	return { findAuthProvider: vi.fn(), getAuthProvider: vi.fn() };
});

const schema = new SchemaBuilder()
	.collection('directus_user_emails', (c) => {
		c.field('id').string()
			.primary()
			.options({ special: ['uuid'] });

		c.field('user').uuid();
		c.field('address').string();
		c.field('contact').boolean();
		c.field('date_created').timestamp();
		c.field('identities').o2m('directus_user_identities', 'email');
	})
	.collection('directus_user_identities', (c) => {
		c.field('id').string()
			.primary()
			.options({ special: ['uuid'] });

		c.field('user').uuid();
		c.field('kind').string();
		c.field('value').string();
		c.field('email').uuid();
	})
	.collection('directus_auth_events', (c) => {
		c.field('id').id();
		c.field('event').string();
		c.field('address').string();
		c.field('from_user').uuid();
		c.field('to_user').uuid();
		c.field('user_created').uuid();
		c.field('ip').string();
		c.field('date_created').timestamp();
	})
	.build();

for (const collection of Object.values(schema.collections)) {
	collection.accountability = null;
}

const admin = {
	user: 'ad000000-0000-4000-8000-000000000000',
	admin: true,
} as Accountability;

describe('an import moves the contact flag to the row holding it (319 A)', () => {
	let database: Knex;

	const importFile = async (mimetype: string, content: string) => {
		await new ImportService({ knex: database, schema, accountability: admin })
			.import('directus_user_emails', mimetype, Readable.from([content]));
	};

	const readRows = async () => {
		return await database('directus_user_emails')
			.select('id', 'contact')
			.orderBy('id');
	};

	beforeEach(async () => {
		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('directus_user_emails', (table) => {
			table.string('id').primary();
			table.string('user');
			table.string('address');
			table.boolean('contact').defaultTo(false);
			table.timestamp('date_created').defaultTo('2026-12-01T00:00:00.000Z');
		});

		await database.raw(
			'CREATE UNIQUE INDEX contact_unique ON directus_user_emails (user)'
			+ ' WHERE contact = 1',
		);

		await database.schema.createTable('directus_user_identities', (table) => {
			table.string('id').primary();
			table.string('user');
			table.string('kind');
			table.string('value');
			table.string('email');
		});

		await database.schema.createTable('directus_auth_events', (table) => {
			table.increments('id');
			table.string('event');
			table.string('address');
			table.string('from_user');
			table.string('to_user');
			table.string('user_created');
			table.string('ip');
			table.timestamp('date_created');
		});
	});

	afterEach(async () => {
		await database.destroy();
	});

	test.each([
		[
			'CSV, the contact row last',
			'text/csv',
			'id,user,address,contact\n'
			+ 'e0000000-0000-4000-8000-000000000001,'
			+ 'ada00000-0000-4000-8000-000000000000,ada-home@example.com,false\n'
			+ 'e0000000-0000-4000-8000-000000000002,'
			+ 'ada00000-0000-4000-8000-000000000000,ada-work@example.com,true\n',
		],
		[
			'CSV, the contact row first',
			'text/csv',
			'id,user,address,contact\n'
			+ 'e0000000-0000-4000-8000-000000000002,'
			+ 'ada00000-0000-4000-8000-000000000000,ada-work@example.com,true\n'
			+ 'e0000000-0000-4000-8000-000000000001,'
			+ 'ada00000-0000-4000-8000-000000000000,ada-home@example.com,false\n',
		],
		[
			'JSON, the contact row last',
			'application/json',
			JSON.stringify([
				{
					id: 'e0000000-0000-4000-8000-000000000001',
					user: 'ada00000-0000-4000-8000-000000000000',
					address: 'ada-home@example.com',
					contact: false,
				},
				{
					id: 'e0000000-0000-4000-8000-000000000002',
					user: 'ada00000-0000-4000-8000-000000000000',
					address: 'ada-work@example.com',
					contact: true,
				},
			]),
		],
	])('%s: imported twice, the same rows', async (_name, mimetype, content) => {
		await importFile(mimetype, content);

		expect(await readRows()).toStrictEqual([
			{ id: 'e0000000-0000-4000-8000-000000000001', contact: 0 },
			{ id: 'e0000000-0000-4000-8000-000000000002', contact: 1 },
		]);

		const writtenSql: string[] = [];

		database.on('query', ({ sql }: { sql: string }) => {
			if (/^(insert|update|delete)/i.test(sql)) {
				writtenSql.push(sql);
			}
		});

		await importFile(mimetype, content);

		expect(writtenSql).toStrictEqual([]);

		expect(await readRows()).toStrictEqual([
			{ id: 'e0000000-0000-4000-8000-000000000001', contact: 0 },
			{ id: 'e0000000-0000-4000-8000-000000000002', contact: 1 },
		]);
	});

	test('a file flagging two addresses of an account is refused', async () => {
		await expect(importFile('application/json', JSON.stringify([
			{
				id: 'e0000000-0000-4000-8000-000000000001',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-home@example.com',
				contact: true,
			},
			{
				id: 'e0000000-0000-4000-8000-000000000002',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-work@example.com',
				contact: true,
			},
		]))).rejects.toThrow(
			'Invalid payload. An account flags only one of its addresses "contact".',
		);

		expect(await readRows()).toStrictEqual([]);
	});

	test.each([
		[
			'JSON, the only address',
			'application/json',
			JSON.stringify([{
				id: 'e0000000-0000-4000-8000-000000000001',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-home@example.com',
				contact: false,
			}]),
		],
		[
			'CSV, the only address',
			'text/csv',
			'id,user,address,contact\n'
			+ 'e0000000-0000-4000-8000-000000000001,'
			+ 'ada00000-0000-4000-8000-000000000000,ada-home@example.com,false\n',
		],
		[
			'JSON, every address',
			'application/json',
			JSON.stringify([
				{
					id: 'e0000000-0000-4000-8000-000000000001',
					user: 'ada00000-0000-4000-8000-000000000000',
					address: 'ada-home@example.com',
					contact: false,
				},
				{
					id: 'e0000000-0000-4000-8000-000000000002',
					user: 'ada00000-0000-4000-8000-000000000000',
					address: 'ada-work@example.com',
					contact: false,
				},
			]),
		],
	])('%s unflagged is refused (334 B)', async (_name, mimetype, content) => {
		await expect(importFile(mimetype, content)).rejects.toThrow(
			'Invalid payload. The address "e0000000-0000-4000-8000-000000000001"'
			+ ' is the account\'s contact address: flag another one contact'
			+ ' instead.',
		);

		expect(await readRows()).toStrictEqual([]);
	});

	test.each([
		['flagged last is contact', false, true],
		['unflagged last is refused', true, false],
	])('an only address sent twice, %s (334 B)', async (_name, first, last) => {
		const importing = importFile('application/json', JSON.stringify([
			{
				id: 'e0000000-0000-4000-8000-000000000001',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-home@example.com',
				contact: first,
			},
			{ id: 'e0000000-0000-4000-8000-000000000001', contact: last },
		]));

		if (last) {
			await importing;

			expect(await readRows()).toStrictEqual([
				{ id: 'e0000000-0000-4000-8000-000000000001', contact: 1 },
			]);
		}
		else {
			await expect(importing).rejects.toThrow(
				'Invalid payload. The address "e0000000-0000-4000-8000-000000000001"'
				+ ' is the account\'s contact address: flag another one contact'
				+ ' instead.',
			);

			expect(await readRows()).toStrictEqual([]);
		}
	});

	test('an only address saying nothing is flagged contact (102 B)', async () => {
		await importFile('application/json', JSON.stringify([{
			id: 'e0000000-0000-4000-8000-000000000001',
			user: 'ada00000-0000-4000-8000-000000000000',
			address: 'ada-home@example.com',
		}]));

		expect(await readRows()).toStrictEqual([
			{ id: 'e0000000-0000-4000-8000-000000000001', contact: 1 },
		]);
	});

	test('what an export holds imports twice, writing nothing more', async () => {
		const exportedRows = JSON.stringify([
			{
				id: 'e0000000-0000-4000-8000-000000000001',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-home@example.com',
				contact: false,
				date_created: '2026-12-01T00:00:00.000Z',
				identities: [],
			},
			{
				id: 'e0000000-0000-4000-8000-000000000002',
				user: 'b0b00000-0000-4000-8000-000000000000',
				address: 'bob-home@example.com',
				contact: true,
				date_created: '2026-12-02T00:00:00.000Z',
				identities: [],
			},
			{
				id: 'e0000000-0000-4000-8000-000000000003',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-work@example.com',
				contact: true,
				date_created: '2026-12-03T00:00:00.000Z',
				identities: [],
			},
		]);

		await importFile('application/json', exportedRows);

		const writtenSql: string[] = [];

		database.on('query', ({ sql }: { sql: string }) => {
			if (/^(insert|update|delete)/i.test(sql)) {
				writtenSql.push(sql);
			}
		});

		await importFile('application/json', exportedRows);

		expect(writtenSql).toStrictEqual([]);

		expect(await readRows()).toStrictEqual([
			{ id: 'e0000000-0000-4000-8000-000000000001', contact: 0 },
			{ id: 'e0000000-0000-4000-8000-000000000002', contact: 1 },
			{ id: 'e0000000-0000-4000-8000-000000000003', contact: 1 },
		]);
	});

	test('two accounts flag one address each', async () => {
		await importFile('application/json', JSON.stringify([
			{
				id: 'e0000000-0000-4000-8000-000000000001',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-home@example.com',
				contact: true,
			},
			{
				id: 'e0000000-0000-4000-8000-000000000002',
				user: 'b0b00000-0000-4000-8000-000000000000',
				address: 'bob-home@example.com',
				contact: true,
			},
		]));

		expect(await readRows()).toStrictEqual([
			{ id: 'e0000000-0000-4000-8000-000000000001', contact: 1 },
			{ id: 'e0000000-0000-4000-8000-000000000002', contact: 1 },
		]);
	});

	describe('an account stored with another contact address', () => {
		beforeEach(async () => {
			await database('directus_user_emails').insert([
				{
					id: 'e0000000-0000-4000-8000-000000000001',
					user: 'ada00000-0000-4000-8000-000000000000',
					address: 'ada-home@example.com',
					contact: true,
				},
				{
					id: 'e0000000-0000-4000-8000-000000000002',
					user: 'ada00000-0000-4000-8000-000000000000',
					address: 'ada-work@example.com',
					contact: false,
				},
			]);

			await database('directus_user_identities').insert({
				id: '1d000000-0000-4000-8000-000000000002',
				user: 'ada00000-0000-4000-8000-000000000000',
				kind: 'mail-link',
				value: 'e0000000-0000-4000-8000-000000000002',
				email: 'e0000000-0000-4000-8000-000000000002',
			});
		});

		test.each([
			['e0000000-0000-4000-8000-000000000002', 'ada-work@example.com'],
			['e0000000-0000-4000-8000-000000000003', 'ada-new@example.com'],
		])('the row unflagging it comes before %s', async (id, address) => {
			await importFile('application/json', JSON.stringify([
				{
					id: 'e0000000-0000-4000-8000-000000000001',
					user: 'ada00000-0000-4000-8000-000000000000',
					address: 'ada-home@example.com',
					contact: false,
				},
				{
					id,
					user: 'ada00000-0000-4000-8000-000000000000',
					address,
					contact: true,
				},
			]));

			expect(
				await database('directus_user_emails')
					.select('id')
					.where('contact', true),
			).toStrictEqual([{ id }]);
		});

		test('a new address comes unflagged beside it', async () => {
			await importFile('application/json', JSON.stringify([{
				id: 'e0000000-0000-4000-8000-000000000003',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-new@example.com',
				contact: false,
			}]));

			expect(await readRows()).toStrictEqual([
				{ id: 'e0000000-0000-4000-8000-000000000001', contact: 1 },
				{ id: 'e0000000-0000-4000-8000-000000000002', contact: 0 },
				{ id: 'e0000000-0000-4000-8000-000000000003', contact: 0 },
			]);
		});

		test('a file unflagging it for no other address is refused', async () => {
			await expect(importFile('application/json', JSON.stringify([{
				id: 'e0000000-0000-4000-8000-000000000001',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-home@example.com',
				contact: false,
			}]))).rejects.toThrow(
				'Invalid payload. The address "e0000000-0000-4000-8000-000000000001"'
				+ ' is the account\'s contact address: flag another one contact'
				+ ' instead.',
			);
		});

		test('outside an import, a second contact address is refused', async () => {
			await expect(new UserEmailsService({
				knex: database,
				schema,
				accountability: admin,
			}).upsertOne({
				id: 'e0000000-0000-4000-8000-000000000003',
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-new@example.com',
				contact: true,
			})).rejects.toThrow(
				'Invalid payload. An account flags only one of its addresses'
				+ ' "contact".',
			);
		});
	});
});
