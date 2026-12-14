import { loadFeature } from '@common/cucumber';
import { describeSubscriptionInstance } from './subscription-steps';

const schemaApplyFeature = loadFeature(
	'./tests/db/routes/system/subscription-schema-apply.feature',
);

describeSubscriptionInstance(({ defineSchemaApplyFeature }) => {
	defineSchemaApplyFeature(schemaApplyFeature);
});
