import { defineEnv } from '@directus/extensions-sdk/scalabus';

/**
 * The variables the examples bundle and its fake providers read, declared so
 * the flags are booleans and the port a number, checked by the API at boot.
 */
export const subscriptionsExamplesEnv = defineEnv({
	prefix: 'SUBSCRIPTIONS_EXAMPLES_',
	vars: {
		SUBSCRIPTIONS_EXAMPLES_FAKE_PROVIDERS: { type: 'boolean' },
		SUBSCRIPTIONS_EXAMPLES_PROVIDERS_PORT: { type: 'number' },
		SUBSCRIPTIONS_EXAMPLES_REAL_PROVIDERS: { type: 'boolean' },
	},
});
