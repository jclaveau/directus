import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const seatsStripeAndPlansFeature = loadFeature(
	'./tests/db/routes/system/subscription-seats-stripe-and-plans.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(seatsStripeAndPlansFeature);
});
