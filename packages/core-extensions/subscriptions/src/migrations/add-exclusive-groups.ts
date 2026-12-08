import { defineMigration } from '@directus/extensions-sdk/scalabus';
import { RUNNING_GROUP_INDEX, RUNNING_STATUSES } from '../constants.js';

/**
 * A payer holds one running subscription per `exclusive_group`. Each plan
 * starts in its own group, its code, so the same plan twice stays refused.
 */
export const addExclusiveGroups = defineMigration(
	'20261208A-add-exclusive-groups',
	{
		async up(knex) {
			await knex.schema.alterTable('subscription_plans', (table) => {
				table.string('exclusive_group', 64)
					.nullable();
			});

			await knex('subscription_plans')
				.update({ exclusive_group: knex.ref('code') });

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.string('exclusive_group', 64)
					.notNullable()
					.alter();

				table.unique(['id', 'exclusive_group']);
			});

			// Null on a row written outside the bundle: the index skips it.
			await knex.schema.alterTable('subscriptions', (table) => {
				table.string('exclusive_group', 64)
					.nullable();
			});

			await knex('subscriptions').update({
				exclusive_group: knex('subscription_plans')
					.select('exclusive_group')
					.where('subscription_plans.id', knex.ref('subscriptions.plan')),
			});

			await knex.schema.alterTable('subscriptions', (table) => {
				// A plan moved to another group moves its subscriptions along.
				table.foreign(['plan', 'exclusive_group'])
					.references(['id', 'exclusive_group'])
					.inTable('subscription_plans')
					.onUpdate('CASCADE');

				// TODO(#610): MariaDB has no partial index: only the checkout's and
				// the resume's own check refuse a second running row there.
				if (knex.client.dialect !== 'mysql') {
					table.unique(['payer', 'exclusive_group'], {
						indexName: RUNNING_GROUP_INDEX,
						// An index takes no bindings: the statuses are inlined.
						predicate: knex.whereRaw(
							`?? in (${RUNNING_STATUSES.map((runningStatus) => {
								return `'${runningStatus}'`;
							}).join(', ')}) and ?? = false`,
							['status', 'cancel_at_period_end'],
						),
					});
				}
			});
		},

		async down(knex) {
			await knex.schema.alterTable('subscriptions', (table) => {
				if (knex.client.dialect !== 'mysql') {
					table.dropUnique(['payer', 'exclusive_group'], RUNNING_GROUP_INDEX);
				}

				table.dropForeign(['plan', 'exclusive_group']);
				table.dropColumn('exclusive_group');
			});

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.dropUnique(['id', 'exclusive_group']);
				table.dropColumn('exclusive_group');
			});
		},
	},
);
