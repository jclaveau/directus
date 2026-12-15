import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const mineFeature = loadFeature(
	'./tests/db/routes/system/subscription-mine.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(mineFeature);
});
