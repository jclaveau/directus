import { InvalidPayloadError } from '@directus/errors';
import type { Knex } from 'knex';
import { refuseRunningGroupRow } from './refuse-running-group.js';

export type PendingSubscriptionCreate = {
	plan: number;
	provider: string;
	/** Set by a checkout, with the columns of migration 20261121A. */
	checkoutColumns?: {
		payer: string;
		custom_amount: string | null;
	};
};

/**
 * The row a checkout names in the provider's metadata as
 * `directus_subscription`: its first sync binds the provider's ids to it. The
 * caller adds its managers and beneficiaries. A concurrent checkout in the
 * payer's group, past the first read, hits the index of running rows: the
 * savepoint keeps the transaction usable to read it again.
 */
export async function createPendingSubscription(
	trx: Knex,
	{ plan, provider, checkoutColumns }: PendingSubscriptionCreate,
): Promise<number> {
	const soldPlan = await trx('subscription_plans')
		.select('code', 'status', 'exclusive_group')
		.where('id', plan)
		.first();

	if (soldPlan === undefined) {
		throw new InvalidPayloadError({
			reason: `Plan ${JSON.stringify(plan)} does not exist`,
		});
	}

	if (soldPlan.status !== 'active') {
		throw new InvalidPayloadError({
			reason: `Plan ${JSON.stringify(soldPlan.code)} is`
				+ ` ${JSON.stringify(soldPlan.status)}, it sells no new subscription`,
		});
	}

	const runningGroupCheck = checkoutColumns === undefined
		? null
		: { payerId: checkoutColumns.payer, exclusiveGroup: soldPlan.exclusive_group };

	if (runningGroupCheck !== null) {
		await refuseRunningGroupRow(trx, runningGroupCheck);
	}

	const createdAt = new Date();

	try {
		const [insertedRow] = await trx.transaction((groupSavepoint) => {
			return groupSavepoint('subscriptions').insert(
				{
					plan,
					provider,
					exclusive_group: soldPlan.exclusive_group,
					status: 'pending',
					cancel_at_period_end: false,
					date_created: createdAt,
					date_updated: createdAt,
					...checkoutColumns,
				},
				['id'],
			);
		});

		return readInsertedId(insertedRow);
	}
	catch (insertError) {
		if (runningGroupCheck !== null) {
			await refuseRunningGroupRow(trx, runningGroupCheck);
		}

		throw insertError;
	}
}

/** MariaDB has no RETURNING: knex hands back the bare insert id there. */
export function readInsertedId(insertedRow: { id: number } | number): number {
	return typeof insertedRow === 'object'
		? insertedRow.id
		: insertedRow;
}
