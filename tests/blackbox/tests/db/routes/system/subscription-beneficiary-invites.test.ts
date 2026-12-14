import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const beneficiaryInvitesFeature = loadFeature(
	'./tests/db/routes/system/subscription-beneficiary-invites.feature',
);

describeSubscriptionInstance(({ defineLifecycleFeature }) => {
	defineLifecycleFeature(beneficiaryInvitesFeature);
});
