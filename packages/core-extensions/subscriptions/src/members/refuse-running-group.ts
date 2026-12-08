import { InvalidPayloadError } from '@directus/errors';
import type { Knex } from 'knex';
import { RUNNING_STATUSES } from '../constants.js';

export type RunningGroupCheck = {
	payerId: string;
	exclusiveGroup: string;
};

/**
 * The partial unique index of migration 20261208A, read first so its refusal
 * names the group, and read again after a concurrent write hit the index.
 */
export async function refuseRunningGroupRow(
	trx: Knex,
	{ payerId, exclusiveGroup }: RunningGroupCheck,
): Promise<void> {
	const runningRow = await trx('subscriptions')
		.select('id')
		.where({
			payer: payerId,
			exclusive_group: exclusiveGroup,
			cancel_at_period_end: false,
		})
		.whereIn('status', RUNNING_STATUSES)
		.orderBy('id')
		.first();

	if (runningRow !== undefined) {
		throw new InvalidPayloadError({
			reason: `Subscription ${JSON.stringify(runningRow.id)} of the payer`
				+ ` already runs in exclusive group ${JSON.stringify(exclusiveGroup)}`,
		});
	}
}
