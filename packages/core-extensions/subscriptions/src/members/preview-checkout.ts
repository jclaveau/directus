import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import type { Knex } from 'knex';
import { readSoldPlan } from './create-checkout.js';
import type { EcbRatesReader } from './ecb-exchange-rates.js';
import {
	type CreditShare,
	readResubscribeCredit,
	splitCheckoutCredit,
} from './read-resubscribe-credit.js';

export type CheckoutLine = { label: string; amount: string };

export type CheckoutPreview = {
	currency: string;
	lines: CheckoutLine[];
	due_today: string;
};

/**
 * What the payer is charged today, before they leave for the provider: the
 * plan's first period, less the unused time of each subscription it ends.
 * Mollie needs a first payment to set the mandate up, Stripe charges nothing
 * while the balance covers the invoice.
 */
export async function previewCheckout({
	database,
	userId,
	requestBody,
	readEcbRates,
}: {
	database: Knex;
	userId: string | null;
	requestBody: unknown;
	readEcbRates?: EcbRatesReader;
}): Promise<CheckoutPreview> {
	if (userId === null) {
		throw new ForbiddenError();
	}

	const { plan: planCode, provider: providerName } = (
		typeof requestBody === 'object' && requestBody !== null
			? requestBody
			: {}
	) as { plan?: unknown; provider?: unknown };

	if (providerName !== 'mollie' && providerName !== 'stripe') {
		throw new InvalidPayloadError({
			reason: `"provider" must be "mollie" or "stripe",`
				+ ` got ${JSON.stringify(providerName ?? null)}`,
		});
	}

	const soldPlan = await readSoldPlan(database, planCode);
	const soldCents = Math.round(Number(soldPlan.amount) * 100);

	const {
		creditCents,
		creditShares,
		uncreditedShares,
	} = await readResubscribeCredit(database, {
		payerId: userId,
		currency: soldPlan.currency,
		creditedAt: new Date(),
		...(readEcbRates === undefined
			? {}
			: { readEcbRates }),
	});

	const dueCents = providerName === 'mollie' && creditCents > 0
		? splitCheckoutCredit({ soldCents, creditCents }).firstPaymentCents
		: Math.max(0, soldCents - creditCents);

	return {
		currency: soldPlan.currency.toUpperCase(),
		lines: [
			{ label: soldPlan.name, amount: formatCents(soldCents) },
			...creditShares.map((creditShare) => {
				return {
					label: labelCreditShare(creditShare),
					amount: formatCents(-creditShare.creditCents),
				};
			}),
			...uncreditedShares.map((uncreditedShare) => {
				return {
					label: `Unused time of plan ${uncreditedShare.planName}`
						+ ` not credited: ${uncreditedShare.refusalReason}`,
					amount: formatCents(0),
				};
			}),
		],
		due_today: formatCents(dueCents),
	};
}

// A credit converted from another currency shows what it was and at what rate.
function labelCreditShare(creditShare: CreditShare): string {
	const shareLabel = `Unused time of plan ${creditShare.planName}`;

	if (creditShare.exchangeRate === null) {
		return shareLabel;
	}

	return `${shareLabel} (${formatCents(creditShare.sourceCents)}`
		+ ` ${creditShare.sourceCurrency}`
		+ ` at ${creditShare.exchangeRate.toFixed(4)})`;
}

function formatCents(amountCents: number): string {
	return (amountCents / 100).toFixed(2);
}
