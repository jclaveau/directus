import { expect, type Locator, type Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';

// The admin module's scenarios, one test each, against a preview booted with
// @scalabus/subscriptions-examples: its fake providers and a Mailpit at
// MAILPIT_URL. Each test resets what an earlier one left as admin.

const BASE_URL = process.env['BASE_URL'] ?? 'http://localhost:8055';
const MAILPIT_URL = process.env['MAILPIT_URL'] ?? 'http://localhost:8025';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? '';

const TESTER_EMAIL = 'tester@example.com';
const FRIEND_EMAIL = 'friend@example.com';

const LINE_TIMEOUT = { timeout: 20_000 };

function readTodayPlusMonth(): string {
	const renewalDate = new Date();
	const todayDay = renewalDate.getUTCDate();

	renewalDate.setUTCMonth(renewalDate.getUTCMonth() + 1);

	// Jan 31 renews on Feb 28, as the providers clamp it.
	if (renewalDate.getUTCDate() !== todayDay) {
		renewalDate.setUTCDate(0);
	}

	return renewalDate.toISOString()
		.slice(0, 10);
}

async function callAdminApi(
	requestMethod: string,
	requestPath: string,
	requestBody?: object,
): Promise<{ data?: unknown }> {
	const loginResponse = await fetch(`${BASE_URL}/auth/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
	});

	if (!loginResponse.ok) {
		throw new Error(
			`The admin login answered ${JSON.stringify(loginResponse.status)}:`
			+ ` ${JSON.stringify(await loginResponse.text())}`,
		);
	}

	const { data: loginData } = await loginResponse.json() as {
		data: { access_token: string };
	};

	const apiResponse = await fetch(`${BASE_URL}${requestPath}`, {
		method: requestMethod,
		headers: {
			'Authorization': `Bearer ${loginData.access_token}`,
			'Content-Type': 'application/json',
		},
		...requestBody === undefined
? {}
: { body: JSON.stringify(requestBody) },
	});

	if (!apiResponse.ok) {
		throw new Error(
			`${requestMethod} ${JSON.stringify(requestPath)} answered`
			+ ` ${JSON.stringify(apiResponse.status)}:`
			+ ` ${JSON.stringify(await apiResponse.text())}`,
		);
	}

	return apiResponse.status === 204
		? {}
		: await apiResponse.json() as { data?: unknown };
}

async function readMailpitMails(): Promise<{ to: string; subject: string }[]> {
	const mailsResponse = await fetch(`${MAILPIT_URL}/api/v1/messages`);

	const { messages: mailpitMessages } = await mailsResponse.json() as {
		messages: { To: { Address: string }[]; Subject: string }[];
	};

	return mailpitMessages.map((mailpitMessage) => {
		return {
			to: mailpitMessage.To.map((mailRecipient) => mailRecipient.Address)
				.join(','),
			subject: mailpitMessage.Subject,
		};
	});
}

async function readInviteToken(): Promise<string> {
	const searchResponse = await fetch(
		`${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${FRIEND_EMAIL}`)}`,
	);

	const { messages: foundMessages } = await searchResponse.json() as {
		messages: { ID: string }[];
	};

	const messageResponse = await fetch(
		`${MAILPIT_URL}/api/v1/message/${foundMessages[0]!.ID}`,
	);

	const { HTML: messageHtml } = await messageResponse.json() as { HTML: string };
	const tokenMatch = /token=([\w.-]+)/.exec(messageHtml);

	if (tokenMatch === null) {
		throw new Error(
			`The invite mail to ${JSON.stringify(FRIEND_EMAIL)} holds no token`,
		);
	}

	return tokenMatch[1]!;
}

async function signIn(page: Page, userEmail: string, userPassword: string) {
	await page.goto('/admin/login', { waitUntil: 'networkidle' });
	await page.fill('input[type="email"]', userEmail);
	await page.fill('input[type="password"]', userPassword);
	await page.getByRole('button', { name: 'Sign In' }).click();

	await page.waitForURL((pageUrl) => !pageUrl.pathname.endsWith('/login'), {
		timeout: 20_000,
	});
}

async function openModule(page: Page) {
	await page.goto('/admin/subscriptions-examples', { waitUntil: 'networkidle' });
}

function findPlanCard(page: Page, planName: string) {
	return page.locator(`.examples-plan[data-plan="${planName}"]`);
}

function findPriceButton(page: Page, planName: string, billingPeriod: string) {
	return findPlanCard(page, planName)
		.locator(`.examples-price[data-period="${billingPeriod}"]`);
}

function findAmountSlider(page: Page) {
	return page.locator('.examples-slider input[type="range"]');
}

/** Clicks the plan's monthly price, or types the amount when one is given. */
async function subscribe(
	page: Page,
	planName: string,
	providerName: string,
	typedAmount?: string,
) {
	await openModule(page);

	if (typedAmount === undefined) {
		await findPriceButton(page, planName, 'monthly')
			.click();
	}
	else {
		await page.getByLabel('Amount', { exact: true })
			.fill(typedAmount);
	}

	await expect(page.locator('.examples-pick'))
		.toHaveText(new RegExp(`^${planName} monthly(,|$)`), LINE_TIMEOUT);

	await page.getByRole('button', { name: `Subscribe with ${providerName}` })
		.click();

	// No ending subscription: the first period is all there is to pay.
	await expect(page.locator('.examples-preview-line').last())
		.toContainText('Due today', LINE_TIMEOUT);

	await page.getByRole('button', { name: `Continue to ${providerName}` })
		.click();
}

async function pickOutcome(page: Page, providerName: string, payOutcome: string) {
	await expect(page).toHaveTitle(`Fake ${providerName} page`, LINE_TIMEOUT);
	await page.getByRole('button', { name: payOutcome, exact: true }).click();
	await page.waitForURL('**/admin/subscriptions-examples', LINE_TIMEOUT);
}

async function subscribePaid(page: Page, planName: string, providerName: string) {
	await subscribe(page, planName, providerName);
	await pickOutcome(page, providerName, 'paid');

	await expect(page.locator('.examples-line').first())
		.toHaveText(new RegExp(`^#\\d+ ${planName} · active$`), LINE_TIMEOUT);
}

/**
 * The bundle refuses removing a subscription's last manager and any invoice or
 * event through the API, so the reset deletes the sample plans' rows in SQL.
 */
function deleteExamplesSubscriptions(): void {
	const examplesSubscriptions = 'SELECT subscriptions.id FROM subscriptions'
		+ ' JOIN subscription_plans ON subscription_plans.id = subscriptions.plan'
		+ ' WHERE subscription_plans.code IN'
		+ " ('basic-month', 'basic-year', 'team-month', 'team-year',"
		+ " 'pro-month', 'pro-year')";

	const deleteStatements = [
		`UPDATE subscriptions SET continues = NULL`
		+ ` WHERE continues IN (${examplesSubscriptions})`,
		...[
			'subscription_beneficiaries',
			'subscription_managers',
			'subscription_events',
			'subscription_invoices',
		].map((childTable) => {
			return `DELETE FROM ${childTable}`
				+ ` WHERE subscription IN (${examplesSubscriptions})`;
		}),
		// Its credited_subscription restricts the credited row's delete.
		`DELETE FROM subscription_credits`
		+ ` WHERE subscription IN (${examplesSubscriptions})`
		+ ` OR credited_subscription IN (${examplesSubscriptions})`,
		`DELETE FROM subscriptions WHERE id IN (${examplesSubscriptions})`,
	];

	for (const dbVariable of ['DB_HOST', 'DB_PORT', 'DB_DATABASE', 'DB_USER']) {
		if (process.env[dbVariable] === undefined) {
			throw new Error(
				`${JSON.stringify(dbVariable)} is unset: the reset needs the database`,
			);
		}
	}

	execFileSync('psql', [
		'--no-psqlrc',
		'--set=ON_ERROR_STOP=1',
		'--single-transaction',
		...deleteStatements.map((deleteStatement) => `--command=${deleteStatement}`),
	], {
		env: {
			...process.env,
			PGHOST: process.env['DB_HOST'],
			PGPORT: process.env['DB_PORT'],
			PGDATABASE: process.env['DB_DATABASE'],
			PGUSER: process.env['DB_USER'],
			PGPASSWORD: process.env['DB_PASSWORD'],
		},
	});
}

async function addBeneficiary(page: Page, beneficiaryEmail: string) {
	await page.getByLabel('Beneficiary email')
		.fill(beneficiaryEmail);

	await page.getByRole('button', { name: 'Add', exact: true }).click();
}

test.beforeEach(async ({ page }) => {
	deleteExamplesSubscriptions();

	await callAdminApi('DELETE', '/users', {
		query: { filter: { email: { _eq: FRIEND_EMAIL } }, limit: -1 },
	});

	await fetch(`${MAILPIT_URL}/api/v1/messages`, { method: 'DELETE' });

	await signIn(page, TESTER_EMAIL, 'tester');
});

test('the module lists the sample plans at their price', async ({ page }) => {
	await openModule(page);

	await expect(page.locator('.examples-line')).toHaveText([
		'Basic',
		'Team',
		'Pro',
		'You have no subscription',
	], LINE_TIMEOUT);

	await expect(page.locator('.examples-price')).toHaveText([
		'10 € / mo',
		'100 € / yr',
		'25 € / mo',
		'250 € / yr',
		'50 € / mo',
		'500 € / yr',
	]);
});

test('a plan card lists its features', async ({ page }) => {
	await openModule(page);

	await expect(findPlanCard(page, 'Team').locator('.examples-features li'))
		.toHaveText(['3 seats', 'Shared workspace', 'Email support'], LINE_TIMEOUT);
});

test('a plan with no features shows no list', async ({ page }) => {
	await callAdminApi('PATCH', '/items/subscription_plans', {
		query: { filter: { name: { _eq: 'Pro' } } },
		data: { features: null },
	});

	try {
		await openModule(page);

		await expect(findPlanCard(page, 'Pro')
			.locator('.examples-price')).toHaveCount(2, LINE_TIMEOUT);

		await expect(findPlanCard(page, 'Pro')
			.locator('.examples-features')).toHaveCount(0);
	}
	finally {
		await callAdminApi('PATCH', '/items/subscription_plans', {
			query: { filter: { name: { _eq: 'Pro' } } },
			data: { features: ['10 seats', 'Shared workspace', 'Priority support'] },
		});
	}
});

test('the module advises Stripe when Mollie fails', async ({ page }) => {
	await openModule(page);

	await expect(page.locator('.examples-advice')).toHaveText(
		'We favour Mollie, a European payment provider; its in-page checkout is'
		+ ' still young. If it fails, pay with Stripe.',
		LINE_TIMEOUT,
	);
});

test('the preview tells why Mollie charges a credit paying periods', async ({
	page,
}) => {
	// No sample subscription holds credit: the preview answer brings the note.
	await page.route(
		'**/subscriptions/checkout/preview',
		async (previewRoute) => {
			const previewResponse = await previewRoute.fetch();

			const { data: checkoutPreview } = await previewResponse.json() as {
				data: Record<string, unknown>;
			};

			await previewRoute.fulfill({
				json: {
					data: {
						...checkoutPreview,
						due_today_note: 'Your credit pays 1 period, yet Mollie'
							+ ' charges a first payment today: it sets up the payment'
							+ ' mandate Mollie needs to take the later payments.',
					},
				},
			});
		},
	);

	await openModule(page);

	await findPriceButton(page, 'Basic', 'monthly')
		.click();

	await page.getByRole('button', { name: 'Subscribe with Mollie' })
		.click();

	await expect(page.locator('.examples-preview-note')).toHaveText(
		'Your credit pays 1 period, yet Mollie charges a first payment today: it'
		+ ' sets up the payment mandate Mollie needs to take the later payments.',
		LINE_TIMEOUT,
	);
});

test(
	'a plan paid at its price on the fake Mollie page shows as'
		+ ' active',
	async ({ page }) => {
		await subscribe(page, 'Basic', 'Mollie');
		await pickOutcome(page, 'Mollie', 'paid');

		await expect(page.locator('.examples-line')).toHaveText([
			/^#\d+ Basic · active$/,
			'10.00 EUR / month',
			`Renews on ${readTodayPlusMonth()}`,
			'Beneficiaries: 1 of 1 seat',
			TESTER_EMAIL,
		], LINE_TIMEOUT);
	},
);

test(
	'a plan paid above its price on the fake Stripe page shows'
		+ ' that price',
	async ({ page }) => {
		await subscribe(page, 'Team', 'Stripe', '30.00');
		await pickOutcome(page, 'Stripe', 'paid');

		await expect(page.locator('.examples-line')).toHaveText([
			/^#\d+ Team · active$/,
			'30.00 EUR / month',
			`Renews on ${readTodayPlusMonth()}`,
			'Beneficiaries: 1 of 3 seats',
			TESTER_EMAIL,
		], LINE_TIMEOUT);
	},
);

// The fakes have only their pay page: the in-page checkout swaps the hosted
// answer for a client token, and Stripe.js for a stub paying the session on
// the fake pay route. The admin's CSP loads no js.stripe.com in hosted mode.
test.describe('the in-page Stripe checkout', () => {
	test.use({ bypassCSP: true });

	const FAKE_STRIPE_SCRIPT = `
		window.Stripe = () => ({
			initCheckoutElementsSdk: ({ clientSecret }) => ({
				createPaymentElement: () => {
					let readyHandler = () => {};

					return {
						on: (eventName, eventHandler) => { readyHandler = eventHandler; },
						mount: (formTarget) => {
							formTarget.textContent = 'Fake card';

							if (window.heldStripeReady) {
								window.fireStripeReady = readyHandler;
							}
							else {
								setTimeout(readyHandler);
							}
						},
					};
				},
				loadActions: async () => ({
					actions: {
						confirm: async (confirmOptions) => {
							if (confirmOptions?.redirect !== 'if_required') {
								window.location.assign('/admin/subscriptions-examples');

								return new Promise(() => {});
							}

							await fetch('/subscriptions-examples/pay/' + clientSecret, {
								method: 'POST',
								headers: {
									'Content-Type': 'application/x-www-form-urlencoded',
								},
								body: 'outcome=paid',
								redirect: 'manual',
							});

							return { type: 'success' };
						},
					},
				}),
			}),
		});
	`;

	test.beforeEach(async ({ page }) => {
		await page.route('https://js.stripe.com/**', (scriptRoute) => {
			return scriptRoute.fulfill({
				contentType: 'text/javascript',
				body: FAKE_STRIPE_SCRIPT,
			});
		});

		await page.route('**/subscriptions/checkout', async (checkoutRoute) => {
			const hostedResponse = await checkoutRoute.fetch();

			const { data: hostedCheckout } = await hostedResponse.json() as {
				data: { subscription: number; url: string };
			};

			await checkoutRoute.fulfill({
				json: {
					data: {
						subscription: hostedCheckout.subscription,
						client_token: hostedCheckout.url.split('/')
							.pop(),
						publishable_key: 'pk_test_examples',
					},
				},
			});
		});
	});

	test('Pay stays disabled until the card form is ready', async ({ page }) => {
		await page.addInitScript(() => {
			(window as unknown as { heldStripeReady: boolean }).heldStripeReady = true;
		});

		await subscribe(page, 'Basic', 'Stripe');
		await expect(page.locator('.examples-checkout')).toContainText('Fake card');

		await expect(page.getByRole('button', { name: 'Pay', exact: true }))
			.toBeDisabled();

		await page.evaluate(() => {
			(window as unknown as { fireStripeReady: () => void }).fireStripeReady();
		});

		await expect(page.getByRole('button', { name: 'Pay', exact: true }))
			.toBeEnabled();
	});

	test('a card paid in the form turns active with no reload', async ({ page }) => {
		await subscribe(page, 'Basic', 'Stripe');
		await expect(page.locator('.examples-checkout')).toContainText('Fake card');

		await page.evaluate(() => {
			(window as unknown as { unreloadedPage: boolean }).unreloadedPage = true;
		});

		await page.getByRole('button', { name: 'Pay', exact: true }).click();

		await expect(page.locator('.examples-line').first())
			.toHaveText(/^#\d+ Basic · active$/, LINE_TIMEOUT);

		await expect(page.locator('.examples-checkout')).toHaveCount(0);

		expect(await page.evaluate(() => {
			return (window as unknown as { unreloadedPage?: boolean }).unreloadedPage;
		})).toBe(true);
	});

	test('the activation dialog ticks its steps, then shows the card', async ({
		page,
	}) => {
		await subscribe(page, 'Basic', 'Stripe');
		await page.getByRole('button', { name: 'Pay', exact: true }).click();

		await expect(page.locator('.examples-activation-step')).toHaveText([
			'Payment received',
			'Subscription active',
			'Access granted',
		], LINE_TIMEOUT);

		await expect(page.locator('.examples-activation')).toBeHidden(LINE_TIMEOUT);

		await expect(page.locator('.examples-line').first())
			.toHaveText(/^#\d+ Basic · active$/, LINE_TIMEOUT);
	});

	test('a seat not granted its access yet leaves the last step waiting', async ({
		page,
	}) => {
		await page.route('**/subscriptions/mine', async (mineRoute) => {
			const mineResponse = await mineRoute.fetch();
			const mineBody = await mineResponse.json();

			return mineRoute.fulfill({
				response: mineResponse,
				json: {
					data: mineBody.data.map((mineRow: object) => {
						return { ...mineRow, access_granted: false };
					}),
				},
			});
		});

		await subscribe(page, 'Basic', 'Stripe');
		await page.getByRole('button', { name: 'Pay', exact: true }).click();

		const activationSteps = page.locator('.examples-activation-step');

		await expect(activationSteps.nth(1))
			.toHaveAttribute('data-state', 'done', LINE_TIMEOUT);

		await expect(activationSteps.nth(2))
			.toHaveAttribute('data-state', 'current');

		await expect(page.locator('.examples-activation')).toBeVisible();
	});

	test('an access late past the polls lets the payer close, still polling', async ({
		page,
	}) => {
		// 20 polls 1.5 s apart, after the checkout.
		test.setTimeout(120_000);

		let mineRequests = 0;

		await page.route('**/subscriptions/mine', async (mineRoute) => {
			mineRequests += 1;

			const mineResponse = await mineRoute.fetch();
			const mineBody = await mineResponse.json();

			return mineRoute.fulfill({
				response: mineResponse,
				json: {
					data: mineBody.data.map((mineRow: object) => {
						return { ...mineRow, access_granted: false };
					}),
				},
			});
		});

		await subscribe(page, 'Basic', 'Stripe');
		await page.getByRole('button', { name: 'Pay', exact: true }).click();

		await expect(page.locator('.examples-activation-wait')).toHaveText(
			'Your payment went through and your subscription is active. Access is'
			+ ' taking longer than usual: you can close this window, it will turn'
			+ ' on by itself within a few minutes.',
			{ timeout: 60_000 },
		);

		await expect(page.locator('.examples-activation-step').nth(2))
			.toHaveAttribute('data-state', 'current');

		await expect(page.getByRole('button', { name: 'Close', exact: true }))
			.toBeEnabled();

		// The bound is read now, the polled count at each poll.
		await expect.poll(() => mineRequests, LINE_TIMEOUT)
			.toBeGreaterThan(mineRequests);
	});

	test('a slow confirm is never sent again while it runs', async ({ page }) => {
		let pendingConfirms = 0;
		let mostPendingConfirms = 0;

		await page.route(
			'**/subscriptions/checkout/confirm',
			async (confirmRoute) => {
				pendingConfirms += 1;
				mostPendingConfirms = Math.max(mostPendingConfirms, pendingConfirms);
				await new Promise((resolveDelay) => setTimeout(resolveDelay, 5000));
				const confirmResponse = await confirmRoute.fetch();
				pendingConfirms -= 1;

				return confirmRoute.fulfill({ response: confirmResponse });
			},
		);

		await subscribe(page, 'Basic', 'Stripe');
		await page.getByRole('button', { name: 'Pay', exact: true }).click();

		const activationDialog = page.locator('.examples-activation');

		await expect(activationDialog).toBeVisible(LINE_TIMEOUT);
		await expect(activationDialog).toBeHidden(LINE_TIMEOUT);
		expect(mostPendingConfirms).toBe(1);
	});

	test('an unpaid checkout offers to pay again', async ({ page }) => {
		await page.route(
			'**/subscriptions/checkout/confirm',
			async (confirmRoute) => {
				const { subscription: confirmedSubscription } = confirmRoute.request()
					.postDataJSON() as { subscription: number };

				await confirmRoute.fulfill({
					json: {
						data: {
							subscription: confirmedSubscription,
							status: 'canceled',
							sync_queued: false,
						},
					},
				});
			},
		);

		await subscribe(page, 'Basic', 'Stripe');
		await page.getByRole('button', { name: 'Pay', exact: true }).click();

		await expect(page.locator('.examples-activation-error'))
			.toHaveText('The payment was not completed.', LINE_TIMEOUT);

		await expect(page.locator('.examples-activation-step').first())
			.toHaveAttribute('data-state', 'failed');

		const activationDialog = page.locator('.examples-activation');

		await expect(activationDialog.getByRole('button')).toHaveText([
			'Pay again with Stripe',
			'Pay with Mollie',
			'Close',
		]);

		await activationDialog.getByRole('button', { name: 'Close' }).click();
		await expect(activationDialog).toBeHidden();
	});

	test('a refused confirm shows its message and retries', async ({ page }) => {
		await page.route(
			'**/subscriptions/checkout/confirm',
			(confirmRoute) => {
				return confirmRoute.fulfill({
					status: 500,
					json: { errors: [{ message: 'The confirm is down' }] },
				});
			},
		);

		await subscribe(page, 'Basic', 'Stripe');
		await page.getByRole('button', { name: 'Pay', exact: true }).click();

		await expect(page.locator('.examples-activation-error'))
			.toHaveText('The confirm is down', LINE_TIMEOUT);

		const activationDialog = page.locator('.examples-activation');

		await expect(activationDialog.getByRole('button'))
			.toHaveText(['Retry', 'Close']);

		await page.unroute('**/subscriptions/checkout/confirm');
		await activationDialog.getByRole('button', { name: 'Retry' }).click();
		await expect(activationDialog).toBeHidden(LINE_TIMEOUT);

		await expect(page.locator('.examples-line').first())
			.toHaveText(/^#\d+ Basic · active$/, LINE_TIMEOUT);
	});
});

// The in-page Mollie form: the stub pays the payment on the fake pay route,
// then goes to the redirect_url the checkout sent, as Mollie's component does.
test.describe('the in-page Mollie checkout', () => {
	test.use({ bypassCSP: true });

	test.beforeEach(async ({ page }) => {
		let checkoutRedirectUrl = '';

		await page.route('**/subscriptions/checkout', async (checkoutRoute) => {
			const checkoutBody = checkoutRoute.request()
				.postDataJSON() as { redirect_url: string };

			checkoutRedirectUrl = checkoutBody.redirect_url;

			const hostedResponse = await checkoutRoute.fetch();

			const { data: hostedCheckout } = await hostedResponse.json() as {
				data: { subscription: number; url: string };
			};

			await checkoutRoute.fulfill({
				json: {
					data: {
						subscription: hostedCheckout.subscription,
						client_token: hostedCheckout.url.split('/')
							.pop(),
						publishable_key: null,
					},
				},
			});
		});

		await page.route('https://js.mollie.com/**', (scriptRoute) => {
			return scriptRoute.fulfill({
				contentType: 'text/javascript',
				body: `
					window.Mollie = {
						Checkout: (clientToken) => ({
							create: () => ({
								mount: (formTarget) => {
									const payButton = document.createElement('button');

									payButton.textContent = 'Fake Mollie pay';

									payButton.addEventListener('click', async () => {
										await fetch('/subscriptions-examples/pay/' + clientToken, {
											method: 'POST',
											headers: {
												'Content-Type': 'application/x-www-form-urlencoded',
											},
											body: 'outcome=paid',
											redirect: 'manual',
										});

										window.location.href = MOLLIE_REDIRECT_URL;
									});

									formTarget.append(payButton);
								},
							}),
						}),
					};
				`.replace(
					'MOLLIE_REDIRECT_URL',
					JSON.stringify(checkoutRedirectUrl),
				),
			});
		});
	});

	test('a payment in the form turns active with no reload', async ({ page }) => {
		await subscribe(page, 'Basic', 'Mollie');

		await page.evaluate(() => {
			(window as unknown as { unreloadedPage: boolean }).unreloadedPage = true;
		});

		await page.getByRole('button', { name: 'Fake Mollie pay' })
			.click();

		await expect(page.locator('.examples-line').first())
			.toHaveText(/^#\d+ Basic · active$/, LINE_TIMEOUT);

		await expect(page.locator('.examples-checkout')).toHaveCount(0);

		expect(await page.evaluate(() => {
			return (window as unknown as { unreloadedPage?: boolean }).unreloadedPage;
		})).toBe(true);
	});
});

// The price slider's scenarios, on the sample plans Basic 10, Team 25 and
// Pro 50 a month, 100, 250 and 500 a year. Each card holds a monthly and a
// yearly price button: a click picks its period, whose slider ends at 60 or
// 600 with a grey mark at each of its prices, and resets the amount to its
// price. Hovering changes nothing.
test.describe('the price slider', () => {
	test.beforeEach(async ({ page }) => {
		await openModule(page);

		await page.getByLabel('Amount', { exact: true })
			.fill('30');

		await expect(findAmountSlider(page)).toHaveValue('30', LINE_TIMEOUT);
	});

	test('the slider starts monthly, ending at 60', async ({ page }) => {
		await expect(page.locator('.examples-slider'))
			.toHaveAttribute('data-period', 'monthly');

		await expect(findAmountSlider(page)).toHaveAttribute('max', '60');
		await expect(page.locator('.examples-amount')).toContainText('€ / month');
	});

	test('a monthly price picks its plan at its price', async ({ page }) => {
		await findPriceButton(page, 'Pro', 'monthly')
			.click();

		await expect(findAmountSlider(page)).toHaveValue('50');

		await expect(page.getByLabel('Amount', { exact: true }))
			.toHaveValue('50');

		await expect(page.locator('.examples-pick')).toHaveText('Pro monthly');
	});

	test('a yearly price moves the slider to the year', async ({ page }) => {
		await findPriceButton(page, 'Team', 'yearly')
			.click();

		await expect(page.locator('.examples-slider'))
			.toHaveAttribute('data-period', 'yearly');

		await expect(findAmountSlider(page)).toHaveAttribute('max', '600');
		await expect(findAmountSlider(page)).toHaveValue('250');
		await expect(page.locator('.examples-amount')).toContainText('€ / year');
		await expect(page.locator('.examples-pick')).toHaveText('Team yearly');
	});

	test('dragging to 35 picks Team with 10 extra', async ({ page }) => {
		await findAmountSlider(page)
			.fill('35');

		await expect(page.getByLabel('Amount', { exact: true }))
			.toHaveValue('35');

		await expect(page.locator('.examples-pick'))
			.toHaveText('Team monthly, with 10.00 EUR extra');

		await expect(page.locator('.examples-plan[data-unlocked="true"]'))
			.toHaveCount(2);
	});

	test('the preview lists the plan, then the extra', async ({ page }) => {
		await page.getByRole('button', { name: 'Subscribe with Stripe' })
			.click();

		// The label and amount spans render with no space between them.
		await expect(page.locator('.examples-preview-line')).toHaveText([
			'Team25.00 €',
			'Extra support5.00 €',
			/^Due today, for [\d-]+ → [\d-]+30\.00 €$/,
		], LINE_TIMEOUT);
	});

	test('typing past the end pins the needle there', async ({ page }) => {
		await page.getByLabel('Amount', { exact: true })
			.fill('130');

		await expect(findAmountSlider(page)).toHaveValue('60');

		await expect(page.locator('.examples-pick'))
			.toHaveText('Pro monthly, with 80.00 EUR extra');
	});

	test('typing under the cheapest plan disables checkout', async ({ page }) => {
		await page.getByLabel('Amount', { exact: true })
			.fill('5');

		await expect(findAmountSlider(page)).toHaveValue('5');

		await expect(page.locator('.examples-pick'))
			.toHaveText('No plan unlocked at this amount');

		await expect(page.locator('.examples-plan[data-unlocked="true"]'))
			.toHaveCount(0);

		await expect(page.getByRole('button', { name: 'Subscribe with Mollie' }))
			.toBeDisabled();

		await expect(page.getByRole('button', { name: 'Subscribe with Stripe' }))
			.toBeDisabled();
	});

	test('the slider is titled as a tip', async ({ page }) => {
		await expect(page.locator('.examples-tip-title'))
			.toHaveText('Promote this app with a tip');
	});

	test('a grey mark sits behind the slider at each monthly price', async ({
		page,
	}) => {
		await expect(page.locator('.examples-mark-label'))
			.toHaveText(['10 €', '25 €', '50 €']);

		await expect(page.locator('.examples-price-mark')).toHaveCount(3);

		await expect(page.locator('.examples-price-mark').first())
			.toHaveCSS('z-index', '0');
	});

	test('a yearly price switches the marks to the yearly prices', async ({
		page,
	}) => {
		await findPriceButton(page, 'Team', 'yearly')
			.click();

		await expect(page.locator('.examples-mark-label'))
			.toHaveText(['100 €', '250 €', '500 €']);
	});

	test('a yearly price clicked from 60 a month moves the needle to it', async ({
		page,
	}) => {
		await page.getByLabel('Amount', { exact: true })
			.fill('60');

		await expect(findAmountSlider(page)).toHaveValue('60');

		await findPriceButton(page, 'Basic', 'yearly')
			.click();

		await expect(findAmountSlider(page)).toHaveAttribute('max', '600');
		await expect(findAmountSlider(page)).toHaveValue('100');
	});

	test('a clicked price puts the needle on its mark', async ({ page }) => {
		await findPriceButton(page, 'Team', 'monthly')
			.click();

		const readCenterX = async (centeredElement: Locator) => {
			const elementBox = await centeredElement.boundingBox();

			return elementBox!.x + elementBox!.width / 2;
		};

		const sliderBox = await findAmountSlider(page).boundingBox();

		// The thumb sits half a thumb in from each end of the input.
		const needleX = sliderBox!.x + 4 + (sliderBox!.width - 8) * 25 / 60;

		expect(Math.abs(await readCenterX(
			page.locator('.examples-price-mark[data-label="25 €"]'),
		) - needleX)).toBeLessThan(1);
	});

	test('hovering a price changes nothing', async ({ page }) => {
		await findPriceButton(page, 'Pro', 'monthly')
			.hover();

		await expect(findAmountSlider(page)).toHaveValue('30');

		await expect(page.locator('.examples-pick'))
			.toHaveText('Team monthly, with 5.00 EUR extra');

		await expect(findPriceButton(page, 'Pro', 'monthly'))
			.toHaveCSS('outline-style', 'none');
	});

	test('only the picked price stands out, unlocked or not', async ({ page }) => {
		const basicPrice = findPriceButton(page, 'Basic', 'monthly');
		const teamPrice = findPriceButton(page, 'Team', 'monthly');
		const proPrice = findPriceButton(page, 'Pro', 'monthly');

		await expect(basicPrice).toHaveAttribute('data-unlocked', 'true');
		await expect(basicPrice).toHaveAttribute('data-picked', 'false');
		await expect(teamPrice).toHaveAttribute('data-picked', 'true');
		await expect(proPrice).toHaveAttribute('data-unlocked', 'false');
		await expect(basicPrice).toHaveCSS('outline-style', 'none');
		await expect(proPrice).toHaveCSS('outline-style', 'none');

		const readBorderColor = (planName: string) => {
			return findPlanCard(page, planName)
				.evaluate((cardElement) => {
					return getComputedStyle(cardElement).borderTopColor;
				});
		};

		const basicBorder = await readBorderColor('Basic');

		expect(await readBorderColor('Pro')).toBe(basicBorder);
		expect(await readBorderColor('Team')).not.toBe(basicBorder);
	});
});

test.describe('the price slider on a phone', () => {
	test.use({ viewport: { width: 390, height: 844 } });

	test('keeps the marks, not their labels', async ({ page }) => {
		await openModule(page);

		await expect(page.locator('.examples-price-mark'))
			.toHaveCount(3, LINE_TIMEOUT);

		await expect(page.locator('.examples-mark-label')).toHaveCount(0);
	});

});

test(
	'a payment paid on the fake page is followed in the activation dialog',
	async ({ page }) => {
		await subscribe(page, 'Basic', 'Mollie');
		await pickOutcome(page, 'Mollie', 'paid');

		const activationDialog = page.locator('.examples-activation');

		await expect(activationDialog).toBeVisible(LINE_TIMEOUT);
		await expect(activationDialog).toBeHidden(LINE_TIMEOUT);

		await expect(page.locator('.examples-line').first())
			.toHaveText(/^#\d+ Basic · active$/, LINE_TIMEOUT);
	},
);

test(
	'a payment canceled on the fake page offers to pay again',
	async ({ page }) => {
		await subscribe(page, 'Basic', 'Mollie');
		await pickOutcome(page, 'Mollie', 'canceled');

		const activationDialog = page.locator('.examples-activation');

		// The canceled payment expires its row; the dialog polls for 30 s.
		await expect(page.locator('.examples-activation-error'))
			.toHaveText('The payment was not completed.', { timeout: 30_000 });

		await expect(activationDialog.getByRole('button')).toHaveText([
			'Pay again with Mollie',
			'Pay with Stripe',
			'Close',
		]);

		await activationDialog.getByRole('button', { name: 'Close' }).click();
		await expect(activationDialog).toBeHidden();

		await expect(page.locator('.examples-line')).toHaveText([
			'Basic',
			'Team',
			'Pro',
			'You have no subscription',
		], LINE_TIMEOUT);
	},
);

test(
	'a seat given by email invites a user, whose mail reaches'
		+ ' Mailpit',
	async ({ page }) => {
		await subscribePaid(page, 'Team', 'Mollie');
		await addBeneficiary(page, FRIEND_EMAIL);

		await expect(page.locator('.examples-line')).toHaveText([
			/^#\d+ Team · active$/,
			'25.00 EUR / month',
			`Renews on ${readTodayPlusMonth()}`,
			'Beneficiaries: 2 of 3 seats',
			FRIEND_EMAIL,
			TESTER_EMAIL,
		], LINE_TIMEOUT);

		await expect.poll(readMailpitMails, LINE_TIMEOUT).toEqual([
			{ to: FRIEND_EMAIL, subject: 'You\'ve been invited' },
		]);
	},
);

test('a beneficiary removed frees its seat, its user kept', async ({ page }) => {
	await subscribePaid(page, 'Team', 'Mollie');
	await addBeneficiary(page, FRIEND_EMAIL);

	await page.locator('.examples-beneficiary', { hasText: FRIEND_EMAIL })
		.getByRole('button', { name: 'Remove' })
		.click();

	await expect(page.locator('.examples-line')).toHaveText([
		/^#\d+ Team · active$/,
		'25.00 EUR / month',
		`Renews on ${readTodayPlusMonth()}`,
		'Beneficiaries: 1 of 3 seats',
		TESTER_EMAIL,
	], LINE_TIMEOUT);

	const friendPath = `/users?fields=email&filter[email][_eq]=${FRIEND_EMAIL}`;

	expect(await callAdminApi('GET', friendPath))
		.toEqual({ data: [{ email: FRIEND_EMAIL }] });
});

test('a full plan refuses one more seat', async ({ page }) => {
	await subscribePaid(page, 'Basic', 'Mollie');
	await addBeneficiary(page, FRIEND_EMAIL);

	await expect(page.locator('.examples-error'))
		.toHaveText(
			'Plan "basic-month" allows 1 beneficiaries, all taken',
			LINE_TIMEOUT,
		);
});

test(
	'a subscription cancelled at period end says when it ends, the plans'
		+ ' offered again',
	async ({ page }) => {
		await subscribePaid(page, 'Basic', 'Stripe');
		await page.getByRole('button', { name: 'Cancel at period end' }).click();

		await expect(page.locator('.examples-line')).toHaveText([
			'Basic',
			'Team',
			'Pro',
			/^#\d+ Basic · active$/,
			'10.00 EUR / month',
			`Ends on ${readTodayPlusMonth()}`,
			'Beneficiaries: 1 of 1 seat',
			TESTER_EMAIL,
		], LINE_TIMEOUT);
	},
);

test(
	'a seated user sees the subscription, not its price nor its'
		+ ' seats',
	async ({ page }) => {
		await subscribePaid(page, 'Team', 'Mollie');
		await addBeneficiary(page, FRIEND_EMAIL);

		await expect.poll(readMailpitMails, LINE_TIMEOUT)
			.toHaveLength(1);

		const inviteToken = await readInviteToken();

		const acceptResponse = await fetch(`${BASE_URL}/users/invite/accept`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ token: inviteToken, password: 'friend' }),
		});

		expect(acceptResponse.status).toBe(204);

		// The seat's access lands with the next sync, every 10 seconds: signed in
		// before it, the friend meets the app's "No App Access" page.
		const friendAccessPath = '/access?fields=policy.name'
			+ `&filter[user][email][_eq]=${FRIEND_EMAIL}`;

		await expect.poll(() => callAdminApi('GET', friendAccessPath), LINE_TIMEOUT)
			.toEqual({ data: [{ policy: { name: 'Examples member' } }] });

		await page.context()
			.clearCookies();

		await signIn(page, FRIEND_EMAIL, 'friend');
		await openModule(page);

		await expect(page.locator('.examples-line')).toHaveText([
			/^#\d+ Team · active$/,
			`Renews on ${readTodayPlusMonth()}`,
		], LINE_TIMEOUT);

		await expect(page.getByRole('button', { name: 'Cancel at period end' }))
			.toHaveCount(0);
	},
);
