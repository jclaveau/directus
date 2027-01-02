import { defineSpawnedWriteFeature } from '../system/spawned-write-steps';

defineSpawnedWriteFeature(
	'./tests/db/routes/users/tfa-disable-rate-limit.feature',
	{
		envOverrides: {
			RATE_LIMITER_AUTH_ENABLED: 'true',
			RATE_LIMITER_AUTH_POINTS: '2',
			RATE_LIMITER_AUTH_BLOCK_DURATION: '45',
		},
	},
);
