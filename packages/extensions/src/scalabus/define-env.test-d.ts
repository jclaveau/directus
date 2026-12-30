import { expectTypeOf, test } from 'vitest';
import { defineEnv } from './define-env.js';

test('types context.env with core\'s variables and its own', () => {
	defineEnv({
		prefix: 'SUBSCRIPTIONS_',
		vars: {
			SUBSCRIPTIONS_TRIAL_DAYS: { type: 'number', default: 14 },
			SUBSCRIPTIONS_PLAN_ID: { type: 'number' },
			SUBSCRIPTIONS_MODE: { type: 'string', values: ['live', 'test'] },
			SUBSCRIPTIONS_MAX_SEATS: { type: 'false | number', default: false },
		},
	}).defineHook('trials', (_register, { env }) => {
		expectTypeOf(env.SUBSCRIPTIONS_TRIAL_DAYS).toEqualTypeOf<number>();
		expectTypeOf(env.SUBSCRIPTIONS_PLAN_ID).toEqualTypeOf<number>();
		expectTypeOf(env.SUBSCRIPTIONS_MODE).toEqualTypeOf<'live' | 'test'>();
		expectTypeOf(env.SUBSCRIPTIONS_MAX_SEATS).toEqualTypeOf<false | number>();
		expectTypeOf(env.CACHE_ENABLED).toEqualTypeOf<boolean>();
	});
});
