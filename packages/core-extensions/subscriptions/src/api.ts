import { defineBundleApi } from '@directus/extensions-sdk/scalabus';
import { subscriptionsCliHook } from './cli/subscriptions-cli-hook.js';
import { subscriptionsEndpoint } from './endpoint.js';
import { subscriptionsHook } from './hook.js';
import { subscriptionsEnv } from './subscriptions-env.js';
import { addCheckoutColumns } from './migrations/add-checkout-columns.js';
import { addCreditColumns } from './migrations/add-credit-columns.js';
import {
	addCreditExchangeRateColumns,
} from './migrations/add-credit-exchange-rate-columns.js';
import { addPlanFeatures } from './migrations/add-plan-features.js';
import { createInvitesTable } from './migrations/create-invites-table.js';
import {
	createInvoicesTable,
} from './migrations/create-invoices-table.js';
import {
	createParkedSyncsPreset,
} from './migrations/create-parked-syncs-preset.js';
import {
	createSubscriptionTables,
} from './migrations/create-subscription-tables.js';
import {
	showSubscriptionCollections,
} from './migrations/show-subscription-collections.js';

export default defineBundleApi({
	env: subscriptionsEnv,
	entries: [
		createSubscriptionTables,
		createParkedSyncsPreset,
		showSubscriptionCollections,
		addCheckoutColumns,
		createInvitesTable,
		createInvoicesTable,
		addPlanFeatures,
		addCreditColumns,
		addCreditExchangeRateColumns,
		subscriptionsCliHook,
		subscriptionsHook,
		subscriptionsEndpoint,
	],
});
