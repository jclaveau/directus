import { InvalidPayloadError } from '@directus/errors';
import type { Knex } from 'knex';
import { RUNNING_STATUSES } from '../constants.js';

export type RunningRowCheck = {
	payerId: string;
	planId: number;
	exclusiveGroupCopy: number | null;
};

/**
 * The partial unique indexes of migration 20261211B, read first so their
 * refusal names the group, or the plan in no group, and read again after a
 * concurrent write hit an index.
 */
export async function refuseSecondRunningRow(
	trx: Knex,
	{ payerId, planId, exclusiveGroupCopy }: RunningRowCheck,
): Promise<void> {
	const runningQuery = trx('subscriptions')
		.where('subscriptions.payer', payerId)
		.where('subscriptions.cancel_at_period_end', false)
		.whereIn('subscriptions.status', RUNNING_STATUSES)
		.orderBy('subscriptions.id')
		.first();

	if (exclusiveGroupCopy === null) {
		const runningRow = await runningQuery
			.join(
				'subscription_plans',
				'subscription_plans.id',
				'subscriptions.plan',
			)
			.select('subscriptions.id', 'subscription_plans.code')
			.where('subscriptions.plan', planId)
			.whereNull('subscriptions.exclusive_group_copy');

		if (runningRow !== undefined) {
			throw new InvalidPayloadError({
				reason: `Subscription ${JSON.stringify(runningRow.id)} of the payer`
					+ ` already runs plan ${JSON.stringify(runningRow.code)}`,
			});
		}

		return;
	}

	const runningRow = await runningQuery
		.join(
			'subscription_exclusive_groups',
			'subscription_exclusive_groups.id',
			'subscriptions.exclusive_group_copy',
		)
		.select('subscriptions.id', 'subscription_exclusive_groups.name')
		.where('subscriptions.exclusive_group_copy', exclusiveGroupCopy);

	if (runningRow !== undefined) {
		throw new InvalidPayloadError({
			reason: `Subscription ${JSON.stringify(runningRow.id)} of the payer`
				+ ` already runs in exclusive group ${JSON.stringify(runningRow.name)}`,
		});
	}
}
