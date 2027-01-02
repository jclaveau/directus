import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability } from '@directus/types';
import knex, { type Knex } from 'knex';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ImportService } from './import-export.js';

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

vi.mock('../utils/validate-user-count-integrity.js');

const schema = new SchemaBuilder()
	.collection('directus_roles', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('name').string();
		c.field('users').o2m('directus_users', 'role');
	})
	.collection('directus_users', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('first_name').string();
		c.field('password').string();
		c.field('tfa_secret').string();
		c.field('status').string();
		c.field('role').uuid();
		c.field('emails').o2m('directus_user_emails', 'user');
		c.field('identities').o2m('directus_user_identities', 'user');
	})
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
		c.field('date_created').timestamp();
	})
	.collection('members', (c) => {
		c.field('id').id();
		c.field('account').m2o('directus_users');
		c.field('account_email').m2o('directus_user_emails');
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

describe('an import of accounts with their addresses', () => {
	let database: Knex;

	const importRows = async (collection: string, rows: object[]) => {
		await new ImportService({ knex: database, schema, accountability: admin })
			.import(
				collection,
				'application/json',
				Readable.from([JSON.stringify(rows)]),
			);
	};

	const readRows = async () => {
		return await database('directus_user_emails')
			.select('address', 'contact')
			.orderBy('address');
	};

	beforeEach(async () => {
		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('directus_roles', (table) => {
			table.string('id').primary();
			table.string('name');
		});

		await database.schema.createTable('directus_users', (table) => {
			table.string('id').primary();
			table.string('first_name');
			table.string('password');
			table.string('tfa_secret');
			table.string('status').defaultTo('active');
			table.string('role');
		});

		await database.schema.createTable('directus_user_emails', (table) => {
			table.string('id').primary();
			table.string('user');
			table.string('address');

			table.boolean('contact').notNullable()
				.defaultTo(false);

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
			table.timestamp('date_created');
		});

		await database.schema.createTable('members', (table) => {
			table.increments('id');
			table.string('account');
			table.string('account_email');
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
		['of a user', 'directus_users', [{
			id: 'ada00000-0000-4000-8000-000000000000',
			emails: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				address: 'ada-home@example.com',
				contact: false,
			}],
		}]],
		['of a user, as alterations', 'directus_users', [{
			id: 'ada00000-0000-4000-8000-000000000000',
			emails: {
				create: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					address: 'ada-home@example.com',
					contact: false,
				}],
			},
		}]],
		['of a role\'s user', 'directus_roles', [{
			id: 'a0100000-0000-4000-8000-000000000000',
			users: [{
				id: 'ada00000-0000-4000-8000-000000000000',
				emails: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					address: 'ada-home@example.com',
					contact: false,
				}],
			}],
		}]],
		['of a member\'s account', 'members', [{
			id: 1,
			account: {
				id: 'ada00000-0000-4000-8000-000000000000',
				emails: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					address: 'ada-home@example.com',
					contact: false,
				}],
			},
		}]],
	])('the only address %s, unflagged, is refused each time (351)', async (
		_name,
		collection,
		rows,
	) => {
		const refusal = 'Invalid payload. The address'
			+ ' "e0000000-0000-4000-8000-000000000001" is the account\'s contact'
			+ ' address: flag another one contact instead.';

		await expect(importRows(collection, rows)).rejects.toThrow(refusal);
		await expect(importRows(collection, rows)).rejects.toThrow(refusal);

		expect(await readRows()).toStrictEqual([]);
		expect(await database('directus_users').select('id')).toStrictEqual([]);
	});

	test('an only address without an id, unflagged, is refused (351)', async () => {
		await expect(importRows('directus_users', [{
			id: 'ada00000-0000-4000-8000-000000000000',
			emails: [{ address: 'Ada-Home@example.com', contact: false }],
		}])).rejects.toThrow(
			/^Invalid payload. The address "[0-9a-f-]{36}" is the account's contact address: flag another one contact instead.$/,
		);

		expect(await readRows()).toStrictEqual([]);
	});

	test('several new addresses, none flagged, are refused (102 B)', async () => {
		await expect(importRows('directus_users', [{
			id: 'ada00000-0000-4000-8000-000000000000',
			emails: [
				{ address: 'ada-home@example.com', contact: false },
				{ address: 'ada-work@example.com', contact: false },
			],
		}])).rejects.toThrow(
			'Invalid payload. An account with several addresses flags one of them'
			+ ' "contact".',
		);

		expect(await readRows()).toStrictEqual([]);
	});

	test('an only address saying nothing is flagged, then left so', async () => {
		const rows = [{
			id: 'ada00000-0000-4000-8000-000000000000',
			emails: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				address: 'ada-home@example.com',
			}],
		}];

		await importRows('directus_users', rows);
		await importRows('directus_users', rows);

		expect(await readRows()).toStrictEqual([
			{ address: 'ada-home@example.com', contact: 1 },
		]);
	});

	test.each([
		['the same address flagged', [{
			id: 'ada00000-0000-4000-8000-000000000000',
			emails: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				contact: true,
			}],
		}], [
			{ address: 'ada-home@example.com', contact: 1 },
		]],
		['a new address flagged', [{
			id: 'ada00000-0000-4000-8000-000000000000',
			emails: [
				{
					id: 'e0000000-0000-4000-8000-000000000001',
					address: 'ada-home@example.com',
					contact: false,
				},
				{
					id: 'e0000000-0000-4000-8000-000000000002',
					address: 'ada-work@example.com',
					contact: true,
				},
			],
		}], [
			{ address: 'ada-home@example.com', contact: 0 },
			{ address: 'ada-work@example.com', contact: 1 },
		]],
	])('the last row of an account counts: %s (319 A, 351)', async (
		_name,
		lastRows,
		storedRows,
	) => {
		const rows = [
			{
				id: 'ada00000-0000-4000-8000-000000000000',
				emails: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					address: 'ada-home@example.com',
					contact: false,
				}],
			},
			...lastRows,
		];

		await importRows('directus_users', rows);

		expect(await readRows()).toStrictEqual(storedRows);
	});

	test('a file unflagging last the contact address is refused (351)', async () => {
		await expect(importRows('directus_users', [
			{
				id: 'ada00000-0000-4000-8000-000000000000',
				emails: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					address: 'ada-home@example.com',
					contact: true,
				}],
			},
			{
				id: 'ada00000-0000-4000-8000-000000000000',
				emails: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					contact: false,
				}],
			},
		])).rejects.toThrow(
			'Invalid payload. The address "e0000000-0000-4000-8000-000000000001"'
			+ ' is the account\'s contact address: flag another one contact'
			+ ' instead.',
		);

		expect(await readRows()).toStrictEqual([]);
	});

	test('a stored contact address waits for the file\'s last row', async () => {
		await importRows('directus_users', [{
			id: 'ada00000-0000-4000-8000-000000000000',
			emails: [{
				id: 'e0000000-0000-4000-8000-000000000001',
				address: 'ada-home@example.com',
				contact: true,
			}],
		}]);

		const handOver = [
			{
				id: 'ada00000-0000-4000-8000-000000000000',
				emails: [{
					id: 'e0000000-0000-4000-8000-000000000001',
					contact: false,
				}],
			},
			{
				id: 'ada00000-0000-4000-8000-000000000000',
				emails: [
					{
						id: 'e0000000-0000-4000-8000-000000000001',
						contact: false,
					},
					{
						id: 'e0000000-0000-4000-8000-000000000002',
						address: 'ada-work@example.com',
						contact: true,
					},
				],
			},
		];

		await importRows('directus_users', handOver);

		expect(await readRows()).toStrictEqual([
			{ address: 'ada-home@example.com', contact: 0 },
			{ address: 'ada-work@example.com', contact: 1 },
		]);
	});

	test('an address nested alone takes the account\'s flag', async () => {
		await importRows('directus_users', [{
			id: 'ada00000-0000-4000-8000-000000000000',
			emails: [{ address: 'ada-home@example.com' }],
		}]);

		await importRows('members', [{
			id: 1,
			account_email: {
				user: 'ada00000-0000-4000-8000-000000000000',
				address: 'ada-work@example.com',
				contact: true,
			},
		}]);

		expect(await readRows()).toStrictEqual([
			{ address: 'ada-home@example.com', contact: 0 },
			{ address: 'ada-work@example.com', contact: 1 },
		]);
	});

	test('an export of accounts imports twice, writing nothing more', async () => {
		const exportedRows = [
			{
				id: 'ada00000-0000-4000-8000-000000000000',
				first_name: 'Ada',
				password: null,
				tfa_secret: null,
				status: 'active',
				role: null,
				emails: [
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
						user: 'ada00000-0000-4000-8000-000000000000',
						address: 'ada-work@example.com',
						contact: true,
						date_created: '2026-12-02T00:00:00.000Z',
						identities: [],
					},
				],
				identities: [],
			},
			{
				id: 'b0b00000-0000-4000-8000-000000000000',
				first_name: 'Bob',
				password: null,
				tfa_secret: null,
				status: 'active',
				role: null,
				emails: [{
					id: 'e0000000-0000-4000-8000-000000000003',
					user: 'b0b00000-0000-4000-8000-000000000000',
					address: 'bob-home@example.com',
					contact: true,
					date_created: '2026-12-03T00:00:00.000Z',
					identities: [],
				}],
				identities: [],
			},
		];

		await importRows('directus_users', exportedRows);

		const writtenSql: string[] = [];

		database.on('query', ({ sql }: { sql: string }) => {
			if (/^(insert|update|delete).*directus_user_/i.test(sql)) {
				writtenSql.push(sql);
			}
		});

		await importRows('directus_users', exportedRows);

		expect(writtenSql).toStrictEqual([]);

		expect(await readRows()).toStrictEqual([
			{ address: 'ada-home@example.com', contact: 0 },
			{ address: 'ada-work@example.com', contact: 1 },
			{ address: 'bob-home@example.com', contact: 1 },
		]);
	});
});
