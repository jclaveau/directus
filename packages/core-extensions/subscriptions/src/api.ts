import { defineBundleApi } from '@directus/extensions-sdk/scalabus';
import { subscriptionsCliHook } from './cli/subscriptions-cli-hook.js';
import { subscriptionsEndpoint } from './endpoint.js';
import { subscriptionsHook } from './hook.js';
import { subscriptionsEnv } from './subscriptions-env.js';
import { addCheckoutColumns } from './migrations/add-checkout-columns.js';
import { addCreditColumns } from './migrations/add-credit-columns.js';
import {
	addExclusiveGroupTable,
} from './migrations/add-exclusive-group-table.js';
import { addExclusiveGroups } from './migrations/add-exclusive-groups.js';
import { createCreditsTable } from './migrations/create-credits-table.js';
import {
	addPendingCheckoutIndex,
} from './migrations/add-pending-checkout-index.js';
import { addPlanFeatures } from './migrations/add-plan-features.js';
import { createInvitesTable } from './migrations/create-invites-table.js';
import {
	createExchangeRatesTable,
} from './migrations/create-exchange-rates-table.js';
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
	requireSubscriptionExclusiveGroups,
} from './migrations/require-subscription-exclusive-groups.js';
import {
	showExclusiveGroupFields,
} from './migrations/show-exclusive-group-fields.js';
import {
	showExclusiveGroupTable,
} from './migrations/show-exclusive-group-table.js';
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
		createExchangeRatesTable,
		createCreditsTable,
		addExclusiveGroups,
		showExclusiveGroupFields,
		requireSubscriptionExclusiveGroups,
		addExclusiveGroupTable,
		showExclusiveGroupTable,
		addPendingCheckoutIndex,
		subscriptionsCliHook,
		subscriptionsHook,
		subscriptionsEndpoint,
	],
});
