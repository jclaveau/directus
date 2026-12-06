import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test('keeps serving after a request aborted mid-body', async () => {
	const fakeProviders = spawn(
		process.execPath,
		[fileURLToPath(new URL('serve-fake-providers.mjs', import.meta.url))],
		{
			env: {
				...process.env,
				SUBSCRIPTIONS_EXAMPLES_PROVIDERS_PORT: '18657',
				PUBLIC_URL: 'http://127.0.0.1:8055',
				SUBSCRIPTIONS_STRIPE_WEBHOOK_SECRET: 'whsec_test_1',
				SUBSCRIPTIONS_MOLLIE_WEBHOOK_SECRETS: 'mollie_secret_1',
			},
		},
	);

	try {
		await once(fakeProviders.stdout, 'data');

		const abortedRequest = connect(18657, '127.0.0.1');
		await once(abortedRequest, 'connect');

		abortedRequest.write(
			'POST /v2/payments HTTP/1.1\r\nHost: 127.0.0.1\r\n'
			+ 'Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{"amo',
		);

		abortedRequest.destroy();

		const paymentsResponse = await fetch(
			'http://127.0.0.1:18657/v2/payments/tr_examples_404',
		);

		expect(paymentsResponse.status).toBe(404);
		expect(fakeProviders.exitCode).toBe(null);
	}
	finally {
		fakeProviders.kill();
	}
});

test('opens a credited Stripe checkout on its credit\'s customer', async () => {
	const fakeProviders = spawn(
		process.execPath,
		[fileURLToPath(new URL('serve-fake-providers.mjs', import.meta.url))],
		{
			env: {
				...process.env,
				SUBSCRIPTIONS_EXAMPLES_PROVIDERS_PORT: '18658',
				PUBLIC_URL: 'http://127.0.0.1:8055',
				SUBSCRIPTIONS_STRIPE_WEBHOOK_SECRET: 'whsec_test_1',
				SUBSCRIPTIONS_MOLLIE_WEBHOOK_SECRETS: 'mollie_secret_1',
			},
		},
	);

	try {
		await once(fakeProviders.stdout, 'data');

		const customerResponse = await fetch('http://127.0.0.1:18658/v1/customers', {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'email=payer%40example.com&balance=-600'
				+ '&metadata%5Bdirectus_subscription%5D=7',
		});

		const sessionResponse = await fetch(
			'http://127.0.0.1:18658/v1/checkout/sessions',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
				body: 'customer=cus_examples_credit_1'
					+ '&subscription_data%5Bmetadata%5D%5Bdirectus_subscription%5D=7'
					+ '&line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=1000'
					+ '&line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=eur',
			},
		);

		expect({
			customerStatus: customerResponse.status,
			customerBody: await customerResponse.json(),
			sessionStatus: sessionResponse.status,
			sessionCustomer: (await sessionResponse.json()).customer,
		}).toEqual({
			customerStatus: 200,
			customerBody: {
				id: 'cus_examples_credit_1',
				object: 'customer',
				livemode: false,
				email: 'payer@example.com',
				balance: -600,
				metadata: { directus_subscription: '7' },
			},
			sessionStatus: 200,
			sessionCustomer: 'cus_examples_credit_1',
		});
	}
	finally {
		fakeProviders.kill();
	}
});
