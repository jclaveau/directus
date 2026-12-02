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

// #782: one IP gets 25 sso requests a minute, so CodeQL's unlimited auth
// routes are limited out of the box.
test('the auth rate limiter is on, at 25 requests per 60 s, by default', () => {
	expect(DEFAULTS.RATE_LIMITER_AUTH_ENABLED).toBe(true);
	expect(DEFAULTS.RATE_LIMITER_AUTH_POINTS).toBe(25);
	expect(DEFAULTS.RATE_LIMITER_AUTH_DURATION).toBe(60);
});
