#!/usr/bin/env node
// Reads, without writing anything, how Mollie (test mode) dates the charges of
// the subscriptions already on the test account: whether a subscription's
// nextPaymentDate follows its newest paid payment's createdAt or its paidAt.
// The subscriptions bundle stores a period start and needs to know which one
// Mollie's schedule anchors on.
//
// Usage:
//   node scripts/mollie-behaviour/mollie-schedule-read.mjs
//
// Env:
//   SUBSCRIPTIONS_MOLLIE_API_KEY  a test_ API key (subscriptions, payments)
//   GITHUB_STEP_SUMMARY           when set, the table is written there too
//
// Prints dates, statuses, methods and intervals only: never the API key, and
// no customer id (the output lands in a public run log).

/* eslint-disable no-console -- a CLI, stdout is its output */
import { appendFileSync } from 'node:fs';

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

async function readMollie(path) {
	const mollieResponse = await fetch(`https://api.mollie.com/v2${path}`, {
		headers: { Authorization: `Bearer ${apiKey}` },
	});

	const responseText = await mollieResponse.text();

	if (!mollieResponse.ok) {
		throw new Error(
			`Mollie GET ${JSON.stringify(path)} answered`
			+ ` ${JSON.stringify(mollieResponse.status)}:`
			+ ` ${JSON.stringify(redactSecrets(responseText))}`,
		);
	}

	return JSON.parse(responseText);
}

const subscriptionList = await readMollie('/subscriptions?limit=250');
const listedSubscriptions = subscriptionList._embedded.subscriptions;
const reportLines = [];

for (const listedSubscription of listedSubscriptions) {
	const paymentList = await readMollie(
		`/customers/${listedSubscription.customerId}`
		+ `/subscriptions/${listedSubscription.id}/payments?limit=250`,
	);

	const subscriptionPayments = paymentList._embedded.payments;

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
