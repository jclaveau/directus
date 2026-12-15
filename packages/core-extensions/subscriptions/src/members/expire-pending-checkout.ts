import { InvalidPayloadError } from '@directus/errors';
import type { Knex } from 'knex';
import { findProvider } from '../providers/create-providers.js';
import type { SubscriptionProviders } from '../providers/types.js';

/** A row a checkout stored that no payment bound yet. */
export type PendingCheckout = {
	id: number;
	provider: string;
	provider_customer_id: string | null;
	date_created: Date | number | string;
};

export function selectPendingCheckout(trx: Knex) {
	return trx('subscriptions')
		.select('id', 'provider', 'provider_customer_id', 'date_created')
		.where('status', 'pending')
		.whereNull('provider_subscription_id');
}

/** One pending row per payer: a checkout stored meanwhile wins the race. */
export function refuseCheckoutInProgress(pendingId: number): never {
	throw new InvalidPayloadError({
		reason: `Checkout of subscription ${JSON.stringify(pendingId)} is already`
			+ ' in progress: pay it, or check out again to replace it',
	});
}

/**
 * Stripe expires the row's page, so it takes no payment for a row about to
 * expire. Mollie can't close a first payment: one paid late is refunded by the
 * sync. Resolves to the resource id of the subscription a page already paid
 * for the row started, expiring nothing then, or null.
 */
export async function expireCheckoutPage(
	enabledProviders: SubscriptionProviders,
	pendingCheckout: PendingCheckout,
): Promise<string | null> {
	const subscriptionProvider = findProvider(
		enabledProviders,
		pendingCheckout.provider,
	);

	const paidSubscription = await subscriptionProvider.expireOpenCheckout?.({
		directusSubscription: pendingCheckout.id,
		customerId: pendingCheckout.provider_customer_id,
		createdAt: new Date(pendingCheckout.date_created),
	}) ?? null;

	return paidSubscription === null
		? null
		: subscriptionProvider.composeResourceId(paidSubscription);
}

/**
 * Only a row no payment bound yet: a paid one keeps the provider's status. Its
 * credit goes back to the next checkout. Resolves to whether it expired it.
 */
export async function expirePendingCheckout(
	trx: Knex,
	subscriptionId: number,
): Promise<boolean> {
	const expiredCount = await trx('subscriptions')
		.where('id', subscriptionId)
		.andWhere('status', 'pending')
		.whereNull('provider_subscription_id')
		.update({ status: 'expired', date_updated: new Date() });

	if (expiredCount === 0) {
		return false;
	}

	await trx('subscription_credits')
		.where('subscription', subscriptionId)
		.whereNull('date_applied')
		.delete();

	return true;
}
