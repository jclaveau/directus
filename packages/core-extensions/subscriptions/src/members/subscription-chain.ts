import type { Knex } from 'knex';
import { TERMINAL_STATUSES } from '../constants.js';
import { ResumedSubscriptionLockedError } from '../errors.js';

/**
 * The row a Mollie resume created to carry on `subscriptionId`, while it, or a
 * row carrying it on in turn, still runs. A resume canceled before its first
 * charge gives the row back: none then.
 */
export async function findOngoingContinuation(
	trx: Knex,
	subscriptionId: number,
	checkedAt: Date,
): Promise<number | null> {
	const chainRow = await trx('subscriptions')
		.select('id', 'status', 'current_period_end')
		.where('continues', subscriptionId)
		.first();

	if (chainRow === undefined) {
		return null;
	}

	const isOngoing = !TERMINAL_STATUSES.includes(chainRow.status)
		|| (chainRow.current_period_end !== null
			&& new Date(chainRow.current_period_end) > checkedAt);

	if (isOngoing) {
		return chainRow.id;
	}

	return await findOngoingContinuation(trx, chainRow.id, checkedAt);
}

/**
 * A resumed row is read-only: its members are changed on its continuation.
 * Only its managers learn it was resumed.
 */
export async function refuseResumedSubscriptionWrite(
	trx: Knex,
	subscriptionId: number,
	userId: string,
): Promise<void> {
	const managerRow = await trx('subscription_managers')
		.first('id')
		.where({ subscription: subscriptionId, user: userId });

	if (managerRow === undefined) {
		return;
	}

	const continuationId = await findOngoingContinuation(
		trx,
		subscriptionId,
		new Date(),
	);

	if (continuationId !== null) {
		throw new ResumedSubscriptionLockedError({
			subscriptionId,
			continuationId,
		});
	}
}

/** The rows `subscriptionId` carries on, newest first. */
export async function listResumedChainIds(
	trx: Knex,
	subscriptionId: number,
): Promise<number[]> {
	const chainRow = await trx('subscriptions')
		.select('continues')
		.where('id', subscriptionId)
		.first();

	if (chainRow === undefined || chainRow.continues === null) {
		return [];
	}

	return [
		chainRow.continues,
		...await listResumedChainIds(trx, chainRow.continues),
	];
}

/**
 * A request deleting seats of a resumed row is refused like the other member
 * writes: the seats are removed on its continuation, which takes the older
 * rows' along.
 */
export async function refuseResumedSeatDelete(
	trx: Knex,
	beneficiaryKeys: (string | number)[],
): Promise<void> {
	const seatRows: { subscription: number }[] = await trx(
		'subscription_beneficiaries',
	)
		.distinct('subscription')
		.whereIn('id', beneficiaryKeys)
		.orderBy('subscription');

	for (const { subscription: subscriptionId } of seatRows) {
		const continuationId = await findOngoingContinuation(
			trx,
			subscriptionId,
			new Date(),
		);

		if (continuationId !== null) {
			throw new ResumedSubscriptionLockedError({
				subscriptionId,
				continuationId,
			});
		}
	}
}
