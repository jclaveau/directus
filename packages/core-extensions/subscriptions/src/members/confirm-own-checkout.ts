import {
	ForbiddenError,
	InvalidPayloadError,
	ServiceUnavailableError,
} from '@directus/errors';
import type { Knex } from 'knex';
import type { SubscriptionProviders } from '../providers/types.js';
import { enqueueCheckoutPayment } from '../sync/enqueue-checkout-payment.js';

export type OwnCheckoutConfirm = {
	database: Knex;
	enabledProviders: SubscriptionProviders;
	userId: string | null;
	subscriptionId: number | undefined;
};

export type ConfirmedCheckout = {
	subscription: number;
	status: string;
	/** True when the lookup of the paid payment, then its sync, is queued. */
	sync_queued: boolean;
};

/**
 * The payer back from the checkout: a Mollie in-page payment sends no webhook,
 * so the next sync batch looks its paid payment up and syncs it, within
 * seconds. Stripe has no lookup: its webhook syncs the checkout.
 */
export async function confirmOwnCheckout({
	database,
	enabledProviders,
	userId,
	subscriptionId,
}: OwnCheckoutConfirm): Promise<ConfirmedCheckout> {
	if (userId === null) {
		throw new ForbiddenError();
	}

	if (subscriptionId === undefined) {
		throw new InvalidPayloadError({
			reason: '"subscription" is required',
		});
	}

	const confirmedSubscription = await database('subscriptions')
		.select('id', 'provider', 'status', 'provider_customer_id')
		.where({ id: subscriptionId, payer: userId })
		.first();

	if (confirmedSubscription === undefined) {
		throw new ForbiddenError();
	}

	const subscriptionProvider = enabledProviders.get(confirmedSubscription.provider);

	if (subscriptionProvider === undefined) {
		throw new ServiceUnavailableError({
			service: confirmedSubscription.provider,
			reason: 'The subscription provider is not enabled',
		});
	}

	const isLookupQueued = confirmedSubscription.status === 'pending'
		&& confirmedSubscription.provider_customer_id !== null
		&& subscriptionProvider.findCheckoutPayment !== undefined;

	if (isLookupQueued) {
		await enqueueCheckoutPayment(database, confirmedSubscription);
	}

	return {
		subscription: confirmedSubscription.id,
		status: confirmedSubscription.status,
		sync_queued: isLookupQueued,
	};
}
