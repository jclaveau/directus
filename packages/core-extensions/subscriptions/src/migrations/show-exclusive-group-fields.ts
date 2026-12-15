import { defineMigration } from '@directus/extensions-sdk/scalabus';

/** Apart from 20261208A, whose schema the unit tests build without fields. */
export const showExclusiveGroupFields = defineMigration(
	'20261208B-show-exclusive-group-fields',
	{
		async up(knex) {
			await knex('directus_fields').insert([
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
			]);
		},

		async down(knex) {
			await knex('directus_fields')
				.whereIn('collection', ['subscription_plans', 'subscriptions'])
				.where('field', 'exclusive_group')
				.delete();
		},
	},
);
