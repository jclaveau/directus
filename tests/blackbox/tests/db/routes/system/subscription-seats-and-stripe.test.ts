import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const seatsAndStripeFeature = loadFeature(
	'./tests/db/routes/system/subscription-seats-and-stripe.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(seatsAndStripeFeature);
});
