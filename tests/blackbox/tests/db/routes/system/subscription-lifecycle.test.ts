import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const lifecycleFeature = loadFeature(
	'./tests/db/routes/system/subscription-lifecycle.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(lifecycleFeature);
});
