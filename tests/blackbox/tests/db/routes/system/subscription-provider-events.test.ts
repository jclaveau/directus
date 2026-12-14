import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const providerEventsFeature = loadFeature(
	'./tests/db/routes/system/subscription-provider-events.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(providerEventsFeature);
});
