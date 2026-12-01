import { describe, expect, test } from 'vitest';
import bundleApi from './api.js';

describe('bundle api', () => {
	test('declares its two migrations and the pay page endpoint', () => {
		expect(bundleApi.entries.map((bundleEntry) => bundleEntry.name)).toEqual([
			'20261121A-seed-examples',
			'20261123A-show-examples-module',
			'subscriptions-examples',
		]);
	});

	test('declares the examples variables on every entry', () => {
		expect(bundleApi.entries.map((bundleEntry) => bundleEntry.env)).toEqual(
			Array(3).fill({
				prefix: 'SUBSCRIPTIONS_EXAMPLES_',
				vars: {
					SUBSCRIPTIONS_EXAMPLES_FAKE_PROVIDERS: { type: 'boolean' },
					SUBSCRIPTIONS_EXAMPLES_PROVIDERS_PORT: { type: 'number' },
				},
			}),
		);
	});
});
