import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const managedAccessFeature = loadFeature(
	'./tests/db/routes/system/subscription-managed-access.feature',
);

describeSubscriptionInstance(({ defineAccessFeature }) => {
	defineAccessFeature(managedAccessFeature);
});
