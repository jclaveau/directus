import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const checkoutFeature = loadFeature(
	'./tests/db/routes/system/subscription-checkout.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(checkoutFeature);
});
