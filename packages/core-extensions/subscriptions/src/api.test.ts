import { describe, expect, test } from 'vitest';
import bundleApi from './api.js';

describe('bundle api', () => {
	test('declares the tables, the CLI, the sync hook and the endpoint', () => {
		expect(bundleApi.format).toBe('scalabus/1');

		expect(bundleApi.entries.map((bundleEntry) => bundleEntry.name)).toEqual([
			'20261105A-create-subscription-tables',
			'20261107A-create-parked-syncs-preset',
			'20261113A-show-subscription-collections',
			'20261121A-add-checkout-columns',
			'20261122A-create-invites-table',
			'20261123A-create-invoices-table',
			'20261203A-add-plan-features',
			'20261204A-add-credit-columns',
			'20261205A-create-exchange-rates-table',
			'20261205B-create-credits-table',
			'20261208A-add-exclusive-groups',
			'20261208B-show-exclusive-group-fields',
			'20261211A-require-subscription-exclusive-groups',
			'20261211B-add-exclusive-group-table',
			'20261211C-show-exclusive-group-table',
			'20261212A-add-pending-checkout-index',
			'subscriptions-cli',
			'subscriptions-sync',
			'subscriptions',
		]);
	});

	test('declares the subscriptions variables on every entry', () => {
		expect(bundleApi.entries.map((bundleEntry) => bundleEntry.env)).toEqual(
			Array(19).fill({
				prefix: 'SUBSCRIPTIONS_',
				vars: {
					SUBSCRIPTIONS_STRIPE_SECRET_KEY: { type: 'string' },
					SUBSCRIPTIONS_STRIPE_WEBHOOK_SECRET: { type: 'string' },
					SUBSCRIPTIONS_STRIPE_PUBLISHABLE_KEY: { type: 'string' },
					SUBSCRIPTIONS_CHECKOUT_UI: { type: 'string' },
					SUBSCRIPTIONS_CREDIT_TIME_UNIT: { type: 'string' },
					SUBSCRIPTIONS_MOLLIE_API_KEY: { type: 'string' },
					SUBSCRIPTIONS_MOLLIE_WEBHOOK_SECRETS: { type: 'string' },
					SUBSCRIPTIONS_MOLLIE_ACCESS_TOKEN: { type: 'string' },
					SUBSCRIPTIONS_RECONCILE_CRON: { type: 'string' },
					SUBSCRIPTIONS_CHECKOUT_URL_ALLOW_LIST: { type: 'string[]' },
				},
			}),
		);
	});
});
