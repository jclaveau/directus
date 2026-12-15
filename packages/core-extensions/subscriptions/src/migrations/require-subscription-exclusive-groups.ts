import { defineMigration } from '@directus/extensions-sdk/scalabus';

/**
 * A row written outside the bundle since 20261208A takes its plan's group, so
 * the running-group index covers every row.
 */
export const requireSubscriptionExclusiveGroups = defineMigration(
	'20261211A-require-subscription-exclusive-groups',
	{
		async up(knex) {
			await knex('subscriptions')
				.whereNull('exclusive_group')
				.update({
					exclusive_group: knex('subscription_plans')
						.select('exclusive_group')
						.where('subscription_plans.id', knex.ref('subscriptions.plan')),
				});

			await knex.schema.alterTable('subscriptions', (table) => {
				table.dropNullable('exclusive_group');
			});
		},

		async down(knex) {
			await knex.schema.alterTable('subscriptions', (table) => {
				table.setNullable('exclusive_group');
			});
		},
	},
);
