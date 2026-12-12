import { defineMigration } from '@directus/extensions-sdk/scalabus';
import { PENDING_CHECKOUT_INDEX } from '../constants.js';

type PendingCheckoutRow = {
	id: number;
	payer: string;
};

/**
 * One pending row per payer, no payment bound: a checkout expires the ones
 * before it. Here each payer keeps their newest; the older ones expire, their
 * unapplied credit deleted, as a checkout does.
 */
export const addPendingCheckoutIndex = defineMigration(
	'20261212A-add-pending-checkout-index',
	{
		async up(knex) {
			const pendingRows: PendingCheckoutRow[] = await knex('subscriptions')
				.select('id', 'payer')
				.where('status', 'pending')
				.whereNull('provider_subscription_id')
				.whereNotNull('payer')
				.orderBy('id', 'desc');

			const keptPayers = new Set<string>();
			const expiredIds: number[] = [];

			for (const pendingRow of pendingRows) {
				if (keptPayers.has(pendingRow.payer)) {
					expiredIds.push(pendingRow.id);
				}
				else {
					keptPayers.add(pendingRow.payer);
				}
			}

			if (expiredIds.length > 0) {
				await knex('subscription_credits')
					.whereIn('subscription', expiredIds)
					.whereNull('date_applied')
					.delete();

				await knex('subscriptions')
					.whereIn('id', expiredIds)
					.update({ status: 'expired', date_updated: new Date() });
			}

			// TODO(#610): MariaDB has no partial index: only the checkout's own
			// expiry keeps one pending row per payer there.
			if (knex.client.dialect !== 'mysql') {
				await knex.schema.alterTable('subscriptions', (table) => {
					table.unique(['payer'], {
						indexName: PENDING_CHECKOUT_INDEX,
						predicate: knex.whereRaw(
							'?? = \'pending\' and ?? is null',
							['status', 'provider_subscription_id'],
						),
					});
				});
			}
		},

		async down(knex) {
			if (knex.client.dialect !== 'mysql') {
				await knex.schema.alterTable('subscriptions', (table) => {
					table.dropIndex(['payer'], PENDING_CHECKOUT_INDEX);
				});
			}
		},
	},
);
