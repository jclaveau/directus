import { ForbiddenError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability } from '@directus/types';
import { oneLine } from '@directus/utils';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ItemsService } from '../../../services/items.js';
import { fetchRawPermissions } from '../../utils/fetch-raw-permissions.js';

vi.mock('../../../database/index', () => {
	return {
		default: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('sqlite'),
	};
});

vi.mock('../../../cache.js', () => {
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
vi.mock('../../../auth.js', () => {
	return { findAuthProvider: vi.fn(), getAuthProvider: vi.fn() };
});

vi.mock('../../lib/fetch-policies.js', () => {
	return { fetchPolicies: vi.fn().mockResolvedValue(['staff']) };
});

vi.mock('../../utils/fetch-raw-permissions.js', () => {
	return { fetchRawPermissions: vi.fn() };
});

const schema = new SchemaBuilder()
	.collection('test_article', (c) => {
		c.field('id').id();
		c.field('title').string();
		c.field('contact').string();
	})
	.collection('directus_users', (c) => {
		c.field('id')
			.string()
			.primary();

		c.field('contact_email').string();
		c.field('primary_identifier').string();
		c.field('emails').o2m('directus_user_emails', 'user');
	})
	.collection('directus_user_emails', (c) => {
		c.field('id')
			.string()
			.primary();

		c.field('user').string();
		c.field('address').string();
		c.field('contact').boolean();
		c.field('date_created').dateTime();
	})
	.build();

for (const collection of Object.values(schema.collections)) {
	collection.accountability = null;
}

let database: Knex;

beforeEach(async () => {
	database = knex.default({
		client: 'sqlite3',
		connection: { filename: ':memory:' },
		useNullAsDefault: true,
		pool: { min: 1, max: 1 },
	});

	await database.schema.createTable('test_article', (table) => {
		table.increments('id');
		table.string('title');
		table.string('contact');
	});

	await database.schema.createTable('directus_users', (table) => {
		table.string('id').primary();
	});

	await database.schema.createTable('directus_user_emails', (table) => {
		table.string('id').primary();
		table.string('user');
		table.string('address');
		table.boolean('contact');
		table.timestamp('date_created');
	});

	await database('directus_users').insert({ id: 'ada' });

	await database('directus_user_emails').insert([
		{ id: 'old', user: 'ada', address: 'old@example.com', contact: false },
		{ id: 'work', user: 'ada', address: 'ada@example.com', contact: true },
	]);
});

afterEach(async () => {
	await database.destroy();
});

const createUnderPreset = async (presets: Record<string, unknown>) => {
	// No grant but this create: directus_user_emails isn't readable
	vi.mocked(fetchRawPermissions).mockResolvedValue([{
		id: 43,
		policy: 'staff',
		collection: 'test_article',
		action: 'create',
		permissions: null,
		validation: null,
		presets,
		fields: ['*'],
	}]);

	await new ItemsService('test_article', {
		knex: database,
		schema,
		accountability: {
			user: 'ada',
			role: null,
			roles: [],
			admin: false,
			app: false,
			ip: null,
		} as Accountability,
	}).createOne({ title: 'hello' });
};

test(oneLine`
	a preset writes the contact address of a user who may not read its addresses
	(330 B)
`, async () => {
	await createUnderPreset({ contact: '$CURRENT_USER.contact_email' });

	expect(await database('test_article').select('title', 'contact'))
		.toStrictEqual([{ title: 'hello', contact: 'ada@example.com' }]);
});

test('a preset reading the dropped email refuses the create (330 B)', async () => {
	await expect(createUnderPreset({ contact: '$CURRENT_USER.email' }))
		.rejects
		.toStrictEqual(new ForbiddenError({
			reason: 'You don\'t have permission to access field "email" in collection'
				+ ' "directus_users" or it does not exist. Queried in root.',
		}));
});
