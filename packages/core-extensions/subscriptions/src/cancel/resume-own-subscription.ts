import { ForbiddenError } from '@directus/errors';
import type { Knex } from 'knex';
import {
	ArchivedPlanResumeError,
	CreditTakenResumeError,
	NoSubscriptionToResumeError,
	SeveralSubscriptionsToResumeError,
} from '../errors.js';
import { recordSubscriptionEvent } from '../events/record-subscription-event.js';
import { findProvider } from '../providers/create-providers.js';
import type { SubscriptionProviders } from '../providers/types.js';
import { enqueueSync, type SyncTarget } from '../queue/sync-queue.js';
import {
	findOngoingContinuation,
	refuseResumedSubscriptionWrite,
} from '../members/subscription-chain.js';
import { refuseSecondRunningRow } from '../members/refuse-running-row.js';
import {
	expireCheckoutPage,
	expirePendingCheckout,
	type PendingCheckout,
	selectPendingCheckout,
} from '../members/expire-pending-checkout.js';
import { listManagedSubscriptions } from './list-managed-subscriptions.js';

export type OwnSubscriptionResume = {
	database: Knex;
	enabledProviders: SubscriptionProviders;
	userId: string | null;
	/** Required once the user manages several canceled subscriptions. */
	subscriptionId?: number | undefined;
};

/**
 * Takes back the user's cancel while its period is still paid. Stripe clears
 * the cancel; Mollie starts a new subscription, stored by the sync with
 * `continues` naming the chain's last row.
 */
export async function resumeOwnSubscription({
	database,
	enabledProviders,
	userId,
	subscriptionId,
}: OwnSubscriptionResume): Promise<void> {
	if (userId === null) {
		throw new ForbiddenError();
	}

	const resumedAt = new Date();
	// Queued past the refusal's rollback: its webhook may never come.
	const paidCheckoutSyncs: SyncTarget[] = [];

	await database.transaction(async (trx) => {
		const canceledQuery = trx('subscriptions')
			.join(
				'subscription_plans',
				'subscription_plans.id',
				'subscriptions.plan',
			)
			.select(
				'subscriptions.id',
				'subscriptions.provider',
				'subscriptions.provider_subscription_id',
				'subscriptions.status',
				'subscriptions.current_period_end',
				'subscriptions.provider_customer_id',
				'subscriptions.payer',
				'subscriptions.plan',
				'subscriptions.exclusive_group_copy',
				'subscription_plans.code as plan_code',
				'subscription_plans.status as plan_status',
			)
			.whereIn('subscriptions.id', listManagedSubscriptions(trx, userId))
			.where('subscriptions.cancel_at_period_end', true)
			.where('subscriptions.current_period_end', '>', resumedAt)
			// A Stripe subscription canceled at Stripe is over: nothing to take back.
			.whereNot((stripeEnded) => {
				stripeEnded
					.where('subscriptions.provider', 'stripe')
					.where('subscriptions.status', 'canceled');
			})
			.orderBy('subscriptions.id');

		if (subscriptionId !== undefined) {
			await refuseResumedSubscriptionWrite(trx, subscriptionId, userId);
			canceledQuery.where('subscriptions.id', subscriptionId);
		}

		// Two resumes of one row would each create a Mollie subscription.
		if (trx.client.dialect === 'postgresql') {
			canceledQuery.forUpdate('subscriptions');
		}

		const resumableSubscriptions = [];

		for (const canceledRow of await canceledQuery) {
			const continuationId = await findOngoingContinuation(
				trx,
				canceledRow.id,
				resumedAt,
			);

			if (continuationId === null) {
				resumableSubscriptions.push(canceledRow);
			}
		}

		const [canceledSubscription, ...otherSubscriptions] = resumableSubscriptions;

		if (canceledSubscription === undefined) {
			throw new NoSubscriptionToResumeError();
		}

		if (otherSubscriptions.length > 0) {
			throw new SeveralSubscriptionsToResumeError({
				subscriptionCount: resumableSubscriptions.length,
			});
		}

		if (canceledSubscription.plan_status === 'archived') {
			throw new ArchivedPlanResumeError({
				planCode: canceledSubscription.plan_code,
			});
		}

		const takingCredit = await trx('subscription_credits')
			.select('subscription')
			.where('credited_subscription', canceledSubscription.id)
			.whereNull('date_applied')
			.first();

		const takingCheckout: PendingCheckout | undefined = takingCredit
			=== undefined
			? undefined
			: await selectPendingCheckout(trx)
				.where('id', takingCredit.subscription)
				.first();

		// A row a payment bound counts the credit off once its sync runs: a resume
		// would pay twice. A pending checkout gives the credit back.
		if (takingCredit !== undefined && takingCheckout === undefined) {
			throw new CreditTakenResumeError({
				takingId: takingCredit.subscription,
				creditedId: canceledSubscription.id,
			});
		}

		if (takingCheckout !== undefined) {
			await expirePendingCheckout(trx, takingCheckout.id);
		}

		// Bought since the cancel, a running row of the group, or of the plan in no
		// group, stays the only one.
		if (canceledSubscription.payer !== null) {
			await refuseSecondRunningRow(trx, {
				payerId: canceledSubscription.payer,
				planId: canceledSubscription.plan,
				exclusiveGroupCopy: canceledSubscription.exclusive_group_copy,
			});
		}

		// A page paid meanwhile binds the row back: its credit stays taken.
		if (takingCheckout !== undefined) {
			const paidResourceId = await expireCheckoutPage(
				enabledProviders,
				takingCheckout,
			);

			if (paidResourceId !== null) {
				paidCheckoutSyncs.push({
					provider: takingCheckout.provider,
					resourceId: paidResourceId,
				});

				throw new CreditTakenResumeError({
					takingId: takingCheckout.id,
					creditedId: canceledSubscription.id,
				});
			}
		}

		const subscriptionProvider = findProvider(
			enabledProviders,
			canceledSubscription.provider,
		);

		const resumedSubscription = await subscriptionProvider.resumeCancel({
			subscriptionId: canceledSubscription.provider_subscription_id,
			customerId: canceledSubscription.provider_customer_id,
			periodEnd: new Date(canceledSubscription.current_period_end),
		});

		await enqueueSync(trx, {
			provider: canceledSubscription.provider,
			resourceId: resumedSubscription.resourceId,
		});

		// The new Mollie row is the sync's to write, from what Mollie holds: the
		// canceled row stays canceled, its event names who resumed it.
		if (!resumedSubscription.isNewSubscription) {
			await trx('subscriptions')
				.where('id', canceledSubscription.id)
				.update({
					cancel_at_period_end: false,
					user_updated: userId,
					date_updated: resumedAt,
				});
		}

		await recordSubscriptionEvent(trx, {
			subscriptionId: canceledSubscription.id,
			status: canceledSubscription.status,
			currentPeriodEnd: canceledSubscription.current_period_end,
			cancelAtPeriodEnd: resumedSubscription.isNewSubscription,
			source: 'user',
			userId,
			recordedAt: resumedAt,
		});
	}).catch(async (resumeError: unknown) => {
		for (const paidCheckoutSync of paidCheckoutSyncs) {
			await enqueueSync(database, paidCheckoutSync);
		}

		throw resumeError;
	});
}
