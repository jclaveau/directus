import knex from 'knex';
import { describe, expect, test } from 'vitest';
import { showExclusiveGroupFields } from './show-exclusive-group-fields.js';
import { showExclusiveGroupTable } from './show-exclusive-group-table.js';

describe('showExclusiveGroupTable', () => {
	test('shows the group table and its dropdown, then the strings', async () => {
		const database = knex({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('directus_collections', (table) => {
			table.string('collection');
			table.string('icon');
			table.boolean('hidden');
			table.integer('sort');
			table.string('group');
			table.string('display_template');
		});

		await database.schema.createTable('directus_fields', (table) => {
			table.increments('id');
			table.string('collection');
			table.string('field');
			table.string('special');
			table.string('interface');
			table.text('options');
			table.string('display');
			table.text('display_options');
			table.boolean('required');
			table.string('note');
			table.boolean('readonly');
			table.boolean('hidden');
		});

		await database.schema.createTable('directus_relations', (table) => {
			table.increments('id');
			table.string('many_collection');
			table.string('many_field');
			table.string('one_collection');
		});

		await showExclusiveGroupFields.config.up(database);
		await showExclusiveGroupTable.config.up(database);

		expect(await database('directus_collections').select()).toEqual([{
			collection: 'subscription_exclusive_groups',
			icon: 'category',
			hidden: 0,
			sort: 1,
			group: 'subscription_plans',
			display_template: '{{name}}',
		}]);

		expect(await database('directus_fields').select()).toEqual([
			{
				id: 3,
				collection: 'subscription_exclusive_groups',
				field: 'id',
				special: null,
				interface: 'input',
				options: null,
				display: null,
				display_options: null,
				required: 0,
				note: null,
				readonly: 1,
				hidden: 1,
			},
			{
				id: 4,
				collection: 'subscription_exclusive_groups',
				field: 'name',
				special: null,
				interface: 'input',
				options: null,
				display: null,
				display_options: null,
				required: 1,
				note: null,
				readonly: 0,
				hidden: 0,
			},
			{
				id: 5,
				collection: 'subscription_plans',
				field: 'exclusive_group',
				special: 'm2o',
				interface: 'select-dropdown-m2o',
				options: '{"template":"{{name}}","enableCreate":false}',
				display: 'related-values',
				display_options: '{"template":"{{name}}"}',
				required: 0,
				note: 'A payer runs one subscription of each group at a time,'
					+ ' and one of each plan in no group',
				readonly: 0,
				hidden: 0,
			},
			{
				id: 6,
				collection: 'subscriptions',
				field: 'exclusive_group_copy',
				special: null,
				interface: 'input',
				options: null,
				display: null,
				display_options: null,
				required: 0,
				note: 'Copy of the plan\'s group, for the one-running-per-group'
					+ ' index; kept by the FK. Written on create: a role'
					+ ' creating subscriptions lists it or uses *',
				readonly: 1,
				hidden: 1,
			},
		]);

		expect(await database('directus_relations').select()).toEqual([{
			id: 1,
			many_collection: 'subscription_plans',
			many_field: 'exclusive_group',
			one_collection: 'subscription_exclusive_groups',
		}]);

		await showExclusiveGroupTable.config.down(database);

		expect(await database('directus_collections').select()).toEqual([]);
		expect(await database('directus_relations').select()).toEqual([]);

		expect(await database('directus_fields')
			.select('collection', 'field', 'note'))
			.toEqual([
				{
					collection: 'subscription_plans',
					field: 'exclusive_group',
					note: 'A payer runs one subscription of each group at a time',
				},
				{
					collection: 'subscriptions',
					field: 'exclusive_group',
					note: 'Its plan\'s, kept along when the plan changes group',
				},
			]);

		await database.destroy();
	});
});
