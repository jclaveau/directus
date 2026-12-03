import { defineMigration } from '@directus/extensions-sdk/scalabus';

/**
 * What a plan card lists under its name, as an array of strings. Not frozen
 * once subscribed: it describes the plan, the provider bills none of it.
 */
export const addPlanFeatures = defineMigration(
	'20261203A-add-plan-features',
	{
		async up(knex) {
			await knex.schema.alterTable('subscription_plans', (table) => {
				table.json('features')
					.nullable();
			});

			await knex('directus_fields').insert({
				collection: 'subscription_plans',
				field: 'features',
				special: 'cast-json',
				interface: 'tags',
				note: 'Listed on the plan card, one line per tag',
				readonly: false,
				hidden: false,
			});
		},

		async down(knex) {
			await knex('directus_fields')
				.where('collection', 'subscription_plans')
				.where('field', 'features')
				.delete();

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.dropColumn('features');
			});
		},
	},
);
