// Named: under Node's ESM the default of this CommonJS package is its exports.
import { createMollieClient } from '@mollie/api-client';
import Stripe from 'stripe';
import type { SubscriptionsConfig } from '../config/read-subscriptions-config.js';
import { UnknownProviderError } from '../errors.js';
import { createMollieSessionCreator } from './create-mollie-session.js';
import {
	limitMollieCalls,
	MOLLIE_CALL_TIMEOUT_MS,
} from './limit-mollie-calls.js';
import { createMollieProvider } from './mollie-provider.js';
import { createStripeProvider } from './stripe-provider.js';
import type { SubscriptionProvider, SubscriptionProviders } from './types.js';

export function createProviders(
	subscriptionsConfig: SubscriptionsConfig,
): SubscriptionProviders {
	const enabledProviders: SubscriptionProviders = new Map();

	if (subscriptionsConfig.stripe !== null) {
		enabledProviders.set('stripe', createStripeProvider(
			new Stripe(subscriptionsConfig.stripe.secretKey),
			subscriptionsConfig.stripe.webhookSecret,
			subscriptionsConfig.stripe.publishableKey,
		));
	}

	if (subscriptionsConfig.mollie !== null) {
		enabledProviders.set('mollie', createMollieProvider(
			limitMollieCalls(
				createMollieClient({ apiKey: subscriptionsConfig.mollie.apiKey }),
				MOLLIE_CALL_TIMEOUT_MS,
			),
			subscriptionsConfig.mollie.webhookSecrets,
			subscriptionsConfig.checkoutUi === 'in_page'
				? createMollieSessionCreator(subscriptionsConfig.mollie.apiKey)
				: null,
		));
	}

	return enabledProviders;
}

export function findProvider(
	enabledProviders: SubscriptionProviders,
	providerName: string,
): SubscriptionProvider {
	const foundProvider = enabledProviders.get(providerName);

	if (foundProvider === undefined) {
		throw new UnknownProviderError({ provider: providerName });
	}

	return foundProvider;
}
