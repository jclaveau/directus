import { defineMigration } from '@directus/extensions-sdk/scalabus';
import type { Knex } from 'knex';
import {
	RUNNING_GROUP_INDEX,
	RUNNING_PLAN_INDEX,
	RUNNING_STATUSES,
} from '../constants.js';

type StringGroupRow = {
	id: number;
	code: string;
	exclusive_group: string;
};

type GroupNameRow = {
	id: number;
	code: string;
	group_name: string | null;
};

// An index takes no bindings: the statuses are inlined.
const RUNNING_PREDICATE_SQL = `?? in (${
	RUNNING_STATUSES.map((runningStatus) => `'${runningStatus}'`).join(', ')
}) and ?? = false`;

/**
 * Groups become rows a plan picks by FK, null meaning no group. A
 * subscription keeps a copy of its plan's group, the FK (plan, copy) keeping
 * it along, so one unique index refuses a payer's second running row of a
 * group, and another one a second running row of a plan in no group.
 */
export const addExclusiveGroupTable = defineMigration(
	'20261211B-add-exclusive-group-table',
	{
		async up(knex) {
			await knex.schema.createTable(
				'subscription_exclusive_groups',
				(table) => {
					table.increments('id');

					table.string('name', 64)
						.notNullable()
						.unique();
				},
			);

			const stringGroupRows: StringGroupRow[] = await knex('subscription_plans')
				.select('id', 'code', 'exclusive_group')
				.orderBy('id');

			const groupPlanIds = new Map<string, number[]>();

			for (const stringGroupRow of stringGroupRows) {
				const isOwnGroup = stringGroupRow.exclusive_group === stringGroupRow.code
					&& stringGroupRows.filter((otherRow) => {
						return otherRow.exclusive_group === stringGroupRow.exclusive_group;
					}).length === 1;

				if (!isOwnGroup) {
					groupPlanIds.set(stringGroupRow.exclusive_group, [
						...groupPlanIds.get(stringGroupRow.exclusive_group) ?? [],
						stringGroupRow.id,
					]);
				}
			}

			await knex.schema.alterTable('subscriptions', (table) => {
				if (knex.client.dialect !== 'mysql') {
					table.dropIndex(['payer', 'exclusive_group'], RUNNING_GROUP_INDEX);
				}

				table.dropForeign(['plan', 'exclusive_group']);
			});

			await knex.schema.alterTable('subscriptions', (table) => {
				table.dropColumn('exclusive_group');

				table.integer('exclusive_group_copy')
					.unsigned()
					.nullable();
			});

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.dropUnique(['id', 'exclusive_group']);
			});

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.dropColumn('exclusive_group');
			});

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.integer('exclusive_group')
					.unsigned()
					.nullable()
					.references('id')
					.inTable('subscription_exclusive_groups')
					.onDelete('RESTRICT');
			});

			for (const [groupName, planIds] of groupPlanIds) {
				const [groupRow] = await knex('subscription_exclusive_groups')
					.insert({ name: groupName }, ['id']);

				const groupId = typeof groupRow === 'object'
					? groupRow.id
					: groupRow;

				await knex('subscription_plans')
					.whereIn('id', planIds)
					.update({ exclusive_group: groupId });

				await knex('subscriptions')
					.whereIn('plan', planIds)
					.update({ exclusive_group_copy: groupId });
			}

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.unique(['id', 'exclusive_group']);
			});

			await knex.schema.alterTable('subscriptions', (table) => {
				// A plan moved to another group moves its subscriptions along; one
				// joining a group from none does not, the plan update hook does.
				table.foreign(['plan', 'exclusive_group_copy'])
					.references(['id', 'exclusive_group'])
					.inTable('subscription_plans')
					.onUpdate('CASCADE');

				// TODO(#610): MariaDB has no partial index: only the checkout's and
				// the resume's own check refuse a second running row there.
				if (knex.client.dialect !== 'mysql') {
					table.unique(['payer', 'exclusive_group_copy'], {
						indexName: RUNNING_GROUP_INDEX,
						predicate: knex.whereRaw(
							RUNNING_PREDICATE_SQL,
							['status', 'cancel_at_period_end'],
						),
					});

					table.unique(['payer', 'plan'], {
						indexName: RUNNING_PLAN_INDEX,
						predicate: knex.whereRaw(
							`${RUNNING_PREDICATE_SQL} and ?? is null`,
							['status', 'cancel_at_period_end', 'exclusive_group_copy'],
						),
					});
				}
			});
		},

		// A group named like an ungrouped plan's code merges both back into one
		// string group: a payer running in both fails the running-group index,
		// and the down with it, until one of the two is renamed.
		async down(knex) {
			const groupNameRows: GroupNameRow[] = await knex('subscription_plans')
				.leftJoin(
					'subscription_exclusive_groups',
					'subscription_exclusive_groups.id',
					'subscription_plans.exclusive_group',
				)
				.select(
					'subscription_plans.id',
					'subscription_plans.code',
					'subscription_exclusive_groups.name as group_name',
				)
				.orderBy('subscription_plans.id');

			await knex.schema.alterTable('subscriptions', (table) => {
				if (knex.client.dialect !== 'mysql') {
					table.dropIndex(['payer', 'plan'], RUNNING_PLAN_INDEX);

					table.dropIndex(
						['payer', 'exclusive_group_copy'],
						RUNNING_GROUP_INDEX,
					);
				}

				table.dropForeign(['plan', 'exclusive_group_copy']);
			});

			await knex.schema.alterTable('subscriptions', (table) => {
				table.dropColumn('exclusive_group_copy');

				table.string('exclusive_group', 64)
					.nullable();
			});

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.dropUnique(['id', 'exclusive_group']);
				table.dropForeign(['exclusive_group']);
			});

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.dropColumn('exclusive_group');
			});

			await knex.schema.alterTable('subscription_plans', (table) => {
				table.string('exclusive_group', 64)
					.nullable();
			});

			for (const groupNameRow of groupNameRows) {
				await knex('subscription_plans')
					.where('id', groupNameRow.id)
					.update({
						exclusive_group: groupNameRow.group_name ?? groupNameRow.code,
					});
			}

			await restoreStringGroups(knex);
			await knex.schema.dropTable('subscription_exclusive_groups');
		},
	},
);

async function restoreStringGroups(knex: Knex) {
	await knex('subscriptions').update({
		exclusive_group: knex('subscription_plans')
			.select('exclusive_group')
			.where('subscription_plans.id', knex.ref('subscriptions.plan')),
	});

	await knex.schema.alterTable('subscription_plans', (table) => {
		table.dropNullable('exclusive_group');
		table.unique(['id', 'exclusive_group']);
	});

	await knex.schema.alterTable('subscriptions', (table) => {
		table.dropNullable('exclusive_group');

		table.foreign(['plan', 'exclusive_group'])
			.references(['id', 'exclusive_group'])
			.inTable('subscription_plans')
			.onUpdate('CASCADE');

		if (knex.client.dialect !== 'mysql') {
			table.unique(['payer', 'exclusive_group'], {
				indexName: RUNNING_GROUP_INDEX,
				predicate: knex.whereRaw(
					RUNNING_PREDICATE_SQL,
					['status', 'cancel_at_period_end'],
				),
			});
		}
	});
}
