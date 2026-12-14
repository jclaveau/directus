import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const exclusiveGroupsFeature = loadFeature(
	'./tests/db/routes/system/subscription-exclusive-groups.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(exclusiveGroupsFeature);
});
