import { expect, test } from 'vitest';
import { DEFAULTS } from './defaults.js';

// Upstream ships this on; a merge that restores it has to fail here.
test('telemetry is off by default', () => {
	expect(DEFAULTS.TELEMETRY).toBe(false);
});

// Raw SQL runs statements in order, so the default does too.
test('a batched write preserves the mutation order by default', () => {
	expect(DEFAULTS.DEFAULT_MUTATION_BATCHING).toBe('preserveMutationOrder');
});

// The admin opens no GraphQL socket, so the surface stays closed until an
// instance turns it on (#756).
test('the GraphQL websocket is off by default', () => {
	expect(DEFAULTS.WEBSOCKETS_GRAPHQL_ENABLED).toBe(false);
});

// #782: one IP gets 100 sso requests a minute, so CodeQL's unlimited auth
// routes are limited out of the box (ruling 65).
test('the auth rate limiter is on, at 100 requests per 60 s, by default', () => {
	expect(DEFAULTS.RATE_LIMITER_AUTH_ENABLED).toBe(true);
	expect(DEFAULTS.RATE_LIMITER_AUTH_POINTS).toBe(100);
	expect(DEFAULTS.RATE_LIMITER_AUTH_DURATION).toBe(60);
});

// rate-limiter-flexible keys every limiter `rlflx:<ip>` unless told otherwise:
// on a redis store the auth limiter would count every request the per-IP
// RATE_LIMITER charged, and 429 an sso login after 100 ordinary requests.
test('the auth rate limiter counts under a redis key prefix of its own', () => {
	expect(DEFAULTS.RATE_LIMITER_AUTH_KEY_PREFIX).toBe('rlflx-auth');
});

// The same shared key, with a budget of 5: on a redis store 5 ordinary requests
// closed the registration of their IP (ruling 67).
test('the registration limiter counts under a redis key prefix of its own', () => {
	expect(DEFAULTS.RATE_LIMITER_REGISTRATION_KEY_PREFIX)
		.toBe('rlflx-registration');
});
