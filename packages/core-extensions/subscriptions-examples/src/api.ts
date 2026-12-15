import { defineBundleApi } from '@directus/extensions-sdk/scalabus';
import { subscriptionsExamplesEndpoint } from './endpoint.js';
import { seedExamples } from './migrations/seed-examples.js';
import { seedPlanFeatures } from './migrations/seed-plan-features.js';
import { showExamplesModule } from './migrations/show-examples-module.js';
import { subscriptionsExamplesEnv } from './subscriptions-examples-env.js';

export default defineBundleApi({
	env: subscriptionsExamplesEnv,
	entries: [
		seedExamples,
		showExamplesModule,
		seedPlanFeatures,
		subscriptionsExamplesEndpoint,
	],
});
