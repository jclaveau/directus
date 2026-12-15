import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const resubscribeCreditFeature = loadFeature(
	'./tests/db/routes/system/subscription-resubscribe-credit.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(resubscribeCreditFeature);
});
