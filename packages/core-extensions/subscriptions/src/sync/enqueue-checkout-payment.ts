import type { Knex } from 'knex';
import type { SubscriptionProvider } from '../providers/types.js';
import { enqueueSync } from '../queue/sync-queue.js';

/** A queue row naming a checkout whose paid payment is still to look up. */
export const CHECKOUT_RESOURCE_PREFIX = 'checkout_';

export type PendingCheckout = {
	id: number;
	provider: string;
	provider_customer_id: string;
};

/**
 * The daily reconcile's search, inline, of a checkout left before its return
 * page: queues the sync of its paid payment, if any.
 */
export async function enqueuePaidCheckoutPayment(
	database: Knex,
	subscriptionProvider: SubscriptionProvider,
	pendingCheckout: PendingCheckout,
): Promise<boolean> {
	const paymentResourceId = await subscriptionProvider.findCheckoutPayment?.({
		customerId: pendingCheckout.provider_customer_id,
		directusSubscription: pendingCheckout.id,
	}) ?? null;

	if (paymentResourceId === null) {
		return false;
	}

	await enqueueSync(database, {
		provider: pendingCheckout.provider,
		resourceId: paymentResourceId,
	});

	return true;
}

/**
 * Queues the lookup of the checkout's paid payment, one row per checkout: a
 * confirm sent again writes nothing, and an existing row keeps its backoff.
 */
export async function enqueueCheckoutPayment(
	database: Knex,
	pendingCheckout: Pick<PendingCheckout, 'id' | 'provider'>,
): Promise<void> {
	await database('subscription_sync_queue')
		.insert({
			provider: pendingCheckout.provider,
			resource_id: `${CHECKOUT_RESOURCE_PREFIX}${pendingCheckout.id}`,
			pending: true,
			attempts: 0,
			next_attempt_at: new Date(),
			last_error: null,
		})
		.onConflict(['provider', 'resource_id'])
		.ignore();
}

/**
 * The batch's lookup of a queued checkout: its paid payment's resource id, or
 * null once the checkout is no longer pending. Throws while it is unpaid, so
 * the queue retries it with its backoff.
 */
export async function findQueuedCheckoutPayment(
	database: Knex,
	subscriptionProvider: SubscriptionProvider,
	checkoutResourceId: string,
): Promise<string | null> {
	const directusSubscription = Number(
		checkoutResourceId.slice(CHECKOUT_RESOURCE_PREFIX.length),
	);

	const pendingCheckout = await database('subscriptions')
		.select('provider_customer_id')
		.where({ id: directusSubscription, status: 'pending' })
		.whereNotNull('provider_customer_id')
		.first();

	if (pendingCheckout === undefined) {
		return null;
	}

	const paymentResourceId = await subscriptionProvider.findCheckoutPayment?.({
		customerId: pendingCheckout.provider_customer_id,
		directusSubscription,
	}) ?? null;

	if (paymentResourceId === null) {
		throw new Error(
			`Checkout ${JSON.stringify(directusSubscription)} has no paid payment`
			+ ' yet',
		);
	}

	return paymentResourceId;
}
