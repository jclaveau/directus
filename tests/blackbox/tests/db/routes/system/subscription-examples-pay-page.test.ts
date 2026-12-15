import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const examplesPayPageFeature = loadFeature(
	'./tests/db/routes/system/subscription-examples-pay-page.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(examplesPayPageFeature);
}, { loadsExamples: true });
