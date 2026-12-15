import { InvalidPayloadError } from '@directus/errors';
import type { Knex } from 'knex';
import {
	refuseCheckoutInProgress,
	selectPendingCheckout,
} from './expire-pending-checkout.js';
import { refuseSecondRunningRow } from './refuse-running-row.js';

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
 * payer's group, or of the plan in no group, past the first read, hits an index
 * of running rows, or a concurrent checkout of the payer the index of pending
 * rows: the savepoint keeps the transaction usable to read it again.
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

	const runningRowCheck = checkoutColumns === undefined
		? null
		: {
			payerId: checkoutColumns.payer,
			planId: plan,
			exclusiveGroupCopy: soldPlan.exclusive_group,
		};

	if (runningRowCheck !== null) {
		await refuseSecondRunningRow(trx, runningRowCheck);
	}

	const createdAt = new Date();

	try {
		const [insertedRow] = await trx.transaction((groupSavepoint) => {
			return groupSavepoint('subscriptions').insert(
				{
					plan,
					provider,
					exclusive_group_copy: soldPlan.exclusive_group,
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
		if (runningRowCheck !== null) {
			await refuseSecondRunningRow(trx, runningRowCheck);
		}

		if (checkoutColumns !== undefined) {
			await refuseStoredCheckout(trx, checkoutColumns.payer);
		}

		throw insertError;
	}
}

/** The insert rolled back: a pending row of the payer is the other one's. */
async function refuseStoredCheckout(
	trx: Knex,
	payerId: string,
): Promise<void> {
	const storedCheckout = await selectPendingCheckout(trx)
		.where('payer', payerId)
		.orderBy('id')
		.first();

	if (storedCheckout !== undefined) {
		refuseCheckoutInProgress(storedCheckout.id);
	}
}

/** MariaDB has no RETURNING: knex hands back the bare insert id there. */
export function readInsertedId(insertedRow: { id: number } | number): number {
	return typeof insertedRow === 'object'
		? insertedRow.id
		: insertedRow;
}
