#!/usr/bin/env node
// Reads, without writing anything, how Mollie (test mode) dates the charges of
// the subscriptions already on the test account: whether a subscription's
// nextPaymentDate follows its newest paid payment's createdAt or its paidAt.
// The subscriptions bundle stores a period start and needs to know which one
// Mollie's schedule anchors on.
//
// With --create-sepa-subscription, it first makes sure one SEPA Direct Debit
// subscription charges daily on the test account (customer, mandate on
// Mollie's test IBAN, 1 EUR every day, 5 charges then done), so later runs
// show how paidAt lags behind createdAt on SEPA. Its description does not
// start with "scalabus probe ", so the webhook probe's cleanup leaves it.
//
// Usage:
//   node scripts/mollie-behaviour/mollie-schedule-read.mjs \
//     [--create-sepa-subscription]
//
// Env:
//   SUBSCRIPTIONS_MOLLIE_API_KEY  a test_ API key (subscriptions, payments)
//   GITHUB_STEP_SUMMARY           when set, the table is written there too
//
// Prints dates, statuses, methods and intervals only: never the API key, and
// no customer id (the output lands in a public run log).

/* eslint-disable no-console -- a CLI, stdout is its output */
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: cliOptions } = parseArgs({
	options: {
		'create-sepa-subscription': { type: 'boolean', default: false },
	},
});

const sepaSubscriptionDescription = 'scalabus sepa schedule probe';

const apiKey = process.env.SUBSCRIPTIONS_MOLLIE_API_KEY ?? '';

if (!/^test_[A-Za-z0-9]+$/.test(apiKey)) {
	throw new Error(
		'SUBSCRIPTIONS_MOLLIE_API_KEY is missing or is not a test_ key',
	);
}

function redactSecrets(rawText) {
	return String(rawText)
		.replace(/(test|live|access|org|pfl|cst)_[A-Za-z0-9]+/g, '$1_REDACTED');
}

const mollieApiBase = 'https://api.mollie.com/v2';

async function callMollie(method, path, requestBody) {
	const mollieResponse = await fetch(`${mollieApiBase}${path}`, {
		method,
		headers: {
			'Authorization': `Bearer ${apiKey}`,
			'Content-Type': 'application/json',
		},
		body: requestBody === undefined
			? undefined
			: JSON.stringify(requestBody),
	});

	const responseText = await mollieResponse.text();

	if (!mollieResponse.ok) {
		throw new Error(
			`Mollie ${method} ${JSON.stringify(redactSecrets(path))} answered`
			+ ` ${JSON.stringify(mollieResponse.status)}:`
			+ ` ${JSON.stringify(redactSecrets(responseText))}`,
		);
	}

	// A DELETE answers 204 with no body.
	return responseText === ''
		? null
		: JSON.parse(responseText);
}

// A list answers 250 items at most; _links.next points at the next page.
async function readAllMolliePages(path, embeddedKey) {
	const listedItems = [];
	let pagePath = path;

	while (pagePath !== null) {
		const mollieList = await callMollie('GET', pagePath);
		listedItems.push(...mollieList._embedded[embeddedKey]);
		const nextHref = mollieList._links.next?.href ?? null;

		if (nextHref !== null && !nextHref.startsWith(mollieApiBase)) {
			throw new Error(
				`Mollie next page ${JSON.stringify(redactSecrets(nextHref))}`
				+ ` is not under ${JSON.stringify(mollieApiBase)}`,
			);
		}

		pagePath = nextHref?.slice(mollieApiBase.length) ?? null;
	}

	return listedItems;
}

async function ensureSepaSubscription() {
	const existingSubscriptions = await readAllMolliePages(
		'/subscriptions?limit=250',
		'subscriptions',
	);

	const runningSepaSubscription = existingSubscriptions
		.find((listedSubscription) => {
			return listedSubscription.description === sepaSubscriptionDescription
				&& listedSubscription.status === 'active';
		});

	if (runningSepaSubscription !== undefined) {
		console.log(`SEPA subscription ${runningSepaSubscription.id} already runs`);
		return;
	}

	const sepaCustomer = await callMollie('POST', '/customers', {
		name: sepaSubscriptionDescription,
	});

	// A customer left without its mandate would pile up at every failed run:
	// it is deleted, and the error that stopped the run is the one thrown.
	try {
		const sepaMandate = await callMollie(
			'POST',
			`/customers/${sepaCustomer.id}/mandates`,
			{
				method: 'directdebit',
				consumerName: 'Scalabus Probe',
				consumerAccount: 'NL55INGB0000000000',
				consumerBic: 'INGBNL2A',
			},
		);

		const sepaSubscription = await callMollie(
			'POST',
			`/customers/${sepaCustomer.id}/subscriptions`,
			{
				amount: { currency: 'EUR', value: '1.00' },
				interval: '1 day',
				times: 5,
				mandateId: sepaMandate.id,
				description: sepaSubscriptionDescription,
			},
		);

		console.log(
			`created SEPA subscription ${sepaSubscription.id},`
			+ ` mandate ${sepaMandate.status},`
			+ ` first charge ${sepaSubscription.startDate}`,
		);
	}
	catch (subscribeError) {
		try {
			await callMollie('DELETE', `/customers/${sepaCustomer.id}`);
		}
		catch (deleteError) {
			throw new Error(
				`${JSON.stringify(subscribeError.message)}, then deleting the`
				+ ` customer failed: ${JSON.stringify(deleteError.message)}`,
			);
		}

		throw subscribeError;
	}
}

if (cliOptions['create-sepa-subscription']) {
	await ensureSepaSubscription();
}

const listedSubscriptions = await readAllMolliePages(
	'/subscriptions?limit=250',
	'subscriptions',
);

const reportLines = [];

for (const listedSubscription of listedSubscriptions) {
	const subscriptionPayments = await readAllMolliePages(
		`/customers/${listedSubscription.customerId}`
		+ `/subscriptions/${listedSubscription.id}/payments?limit=250`,
		'payments',
	);

	reportLines.push(
		`### ${listedSubscription.id}`,
		'',
		'```',
		`status          ${listedSubscription.status}`,
		`method          ${listedSubscription.method ?? 'null'}`,
		`interval        ${listedSubscription.interval}`,
		`startDate       ${listedSubscription.startDate}`,
		`nextPaymentDate ${listedSubscription.nextPaymentDate ?? '—'}`,
		`createdAt       ${listedSubscription.createdAt}`,
		`canceledAt      ${listedSubscription.canceledAt ?? '—'}`,
		'',
		'status   method        createdAt                  '
		+ 'paidAt                     dueDate',
	);

	for (const subscriptionPayment of subscriptionPayments) {
		reportLines.push([
			subscriptionPayment.status.padEnd(8),
			String(subscriptionPayment.method).padEnd(13),
			subscriptionPayment.createdAt.padEnd(26),
			(subscriptionPayment.paidAt ?? '—').padEnd(26),
			subscriptionPayment.dueDate ?? '—',
		].join(' '));
	}

	reportLines.push('```', '');
}

const reportText = redactSecrets([
	`## Mollie schedule: ${listedSubscriptions.length} subscriptions`,
	'',
	...reportLines,
].join('\n'));

console.log(reportText);

if (process.env.GITHUB_STEP_SUMMARY) {
	appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${reportText}\n`);
}
