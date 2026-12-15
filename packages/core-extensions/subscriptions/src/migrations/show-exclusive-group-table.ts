import { defineMigration } from '@directus/extensions-sdk/scalabus';

const GROUP_COLLECTION = 'subscription_exclusive_groups';

const PREVIOUS_GROUP_FIELDS = [
	{
		collection: 'subscription_plans',
		field: 'exclusive_group',
		interface: 'input',
		required: true,
		note: 'A payer runs one subscription of each group at a time',
		readonly: false,
		hidden: false,
	},
	{
		collection: 'subscriptions',
		field: 'exclusive_group',
		interface: 'input',
		required: false,
		note: 'Its plan\'s, kept along when the plan changes group',
		readonly: true,
		hidden: false,
	},
];

const GROUP_FIELDS = [
	{
		collection: GROUP_COLLECTION,
		field: 'id',
		interface: 'input',
		required: false,
		readonly: true,
		hidden: true,
	},
	{
		collection: GROUP_COLLECTION,
		field: 'name',
		interface: 'input',
		required: true,
		readonly: false,
		hidden: false,
	},
	{
		collection: 'subscription_plans',
		field: 'exclusive_group',
		special: 'm2o',
		interface: 'select-dropdown-m2o',
		// A nested create is refused by copyJoinedExclusiveGroup: a group is
		// made in its own collection, then picked here.
		options: JSON.stringify({ template: '{{name}}', enableCreate: false }),
		display: 'related-values',
		display_options: JSON.stringify({ template: '{{name}}' }),
		required: false,
		note: 'A payer runs one subscription of each group at a time,'
			+ ' and one of each plan in no group',
		readonly: false,
		hidden: false,
	},
	{
		collection: 'subscriptions',
		field: 'exclusive_group_copy',
		interface: 'input',
		required: false,
		note: 'Copy of the plan\'s group, for the one-running-per-group index;'
			+ ' kept by the FK. Written on create: a role creating'
			+ ' subscriptions lists it or uses *',
		readonly: true,
		hidden: true,
	},
];

/** Apart from 20261211B, whose schema the unit tests build without fields. */
export const showExclusiveGroupTable = defineMigration(
	'20261211C-show-exclusive-group-table',
	{
		async up(knex) {
			await knex('directus_fields')
				.whereIn('collection', ['subscription_plans', 'subscriptions'])
				.where('field', 'exclusive_group')
				.delete();

			await knex('directus_collections').insert({
				collection: GROUP_COLLECTION,
				icon: 'category',
				hidden: false,
				sort: 1,
				group: 'subscription_plans',
				display_template: '{{name}}',
			});

			await knex('directus_fields').insert(GROUP_FIELDS);

			await knex('directus_relations').insert({
				many_collection: 'subscription_plans',
				many_field: 'exclusive_group',
				one_collection: GROUP_COLLECTION,
			});
		},

		async down(knex) {
			await knex('directus_relations')
				.where('many_collection', 'subscription_plans')
				.where('many_field', 'exclusive_group')
				.delete();

			for (const groupField of GROUP_FIELDS) {
				await knex('directus_fields')
					.where('collection', groupField.collection)
					.where('field', groupField.field)
					.delete();
			}

			await knex('directus_collections')
				.where('collection', GROUP_COLLECTION)
				.delete();

			await knex('directus_fields').insert(PREVIOUS_GROUP_FIELDS);
		},
	},
);
