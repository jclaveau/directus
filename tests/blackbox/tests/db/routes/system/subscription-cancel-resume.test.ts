import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const cancelResumeFeature = loadFeature(
	'./tests/db/routes/system/subscription-cancel-resume.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(cancelResumeFeature);
});
