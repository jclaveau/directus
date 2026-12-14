import { ForbiddenError } from '@directus/errors';
import Big from 'big.js';
import type { Knex } from 'knex';
import { addBillingInterval } from '../providers/add-billing-interval.js';
import type { SubscriptionProviders } from '../providers/types.js';
import { readPlanInterval } from '../sync/sync-subscription.js';
import {
	readAmountCents,
	readCustomAmount,
	readEnabledProviderName,
	readSoldCents,
	readSoldPlan,
} from './create-checkout.js';
import { readCreditRefunds } from './read-credit-refunds.js';
import {
	type CreditShare,
	type CreditTimeUnit,
	readSoldCredit,
	splitCheckoutCredit,
} from './read-resubscribe-credit.js';

export type CheckoutLine = { label: string; amount: string };

export type CheckoutPreview = {
	currency: string;
	lines: CheckoutLine[];
	due_today: string;
	due_today_period: { start: string; end: string };
	/** Why Mollie charges today while the credit pays whole periods. */
	due_today_note?: string;
	/** Echoed by the checkout, which then credits what this preview showed. */
	credited_at: string;
};

/**
 * What the payer is charged today, before they leave for the provider: the
 * plan's first period, plus the extra paid above its price, less the unused
 * time of each subscription it ends.
 * Mollie needs a first payment to set the mandate up, Stripe charges nothing
 * while the balance covers the invoice.
 */
export async function previewCheckout({
	creditTimeUnit,
	database,
	enabledProviders,
	userId,
	requestBody,
	logger,
}: {
	creditTimeUnit: CreditTimeUnit;
	database: Knex;
	enabledProviders: SubscriptionProviders;
	userId: string | null;
	requestBody: unknown;
	logger: { warn: (message: string) => void };
}): Promise<CheckoutPreview> {
	if (userId === null) {
		throw new ForbiddenError();
	}

	const {
		plan: planCode,
		provider: providerName,
		custom_amount: customAmount,
	} = (
		typeof requestBody === 'object' && requestBody !== null
			? requestBody
			: {}
	) as { plan?: unknown; provider?: unknown; custom_amount?: unknown };

	const enabledName = readEnabledProviderName(providerName, enabledProviders);
	const checkedAmount = readCustomAmount(customAmount);
	const soldPlan = await readSoldPlan(database, planCode);
	const planCents = readAmountCents(soldPlan.amount);
	const soldCents = readSoldCents(soldPlan.amount, checkedAmount);

	const creditedAt = new Date();

	const {
		creditCents,
		creditShares,
		uncreditedShares,
	} = await readSoldCredit(database, {
		creditTimeUnit,
		payerId: userId,
		currency: soldPlan.currency,
		creditedAt,
		soldCents,
		creditRefunds: await readCreditRefunds(database, {
			enabledProviders,
			payerId: userId,
			creditedAt,
			logger,
		}),
	});

	// Mollie charges today the first period the credit does not cover.
	const { coveredPeriods, firstPaymentCents } = enabledName === 'mollie'
		&& creditCents > 0
		? splitCheckoutCredit({ soldCents, creditCents })
		: {
			coveredPeriods: 0,
			firstPaymentCents: Math.max(0, soldCents - creditCents),
		};

	const planInterval = readPlanInterval(soldPlan);
	const checkoutDate = new Date();

	return {
		currency: soldPlan.currency.toUpperCase(),
		lines: [
			{ label: soldPlan.name, amount: formatCents(planCents) },
			...soldCents === planCents
				? []
				: [{
					label: 'Extra support',
					amount: formatCents(soldCents - planCents),
				}],
			...creditShares.map((creditShare) => {
				return {
					label: labelCreditShare(creditShare, creditTimeUnit),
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
			// The credit left past the first payment pays these periods: the lines
			// add up to what is due.
			...coveredPeriods === 0
				? []
				: [{
					label: coveredPeriods === 1
						? '1 period paid by credit'
						: `${coveredPeriods} periods paid by credit`,
					amount: formatCents(coveredPeriods * soldCents),
				}],
			// Stripe keeps the credit past the plan on the customer's balance.
			...enabledName === 'mollie' || creditCents <= soldCents
				? []
				: [{
					label: 'Credit kept for later payments',
					amount: formatCents(creditCents - soldCents),
				}],
		],
		due_today: formatCents(firstPaymentCents),
		due_today_period: {
			start: formatDay(
				addBillingInterval(checkoutDate, planInterval, coveredPeriods),
			),
			// From the checkout day, as Mollie's start date: Jan 31 → Mar 31.
			end: formatDay(
				addBillingInterval(checkoutDate, planInterval, coveredPeriods + 1),
			),
		},
		// Mollie takes later payments only on a mandate, which a first payment
		// above zero sets up: the credit cannot pay that one.
		...coveredPeriods === 0
			? {}
			: {
				due_today_note: `Your credit pays ${coveredPeriods === 1
					? '1 period'
					: `${coveredPeriods} periods`}, yet Mollie charges a first`
					+ ' payment today: it sets up the payment mandate Mollie needs to'
					+ ' take the later payments.',
			},
		credited_at: creditedAt.toISOString(),
	};
}

// Minutes and seconds would print counts too long to read.
const COUNTED_UNIT_NAMES: Partial<Record<CreditTimeUnit, string>> = {
	hour: 'hours',
	day: 'days',
};

/**
 * Days and hours show the unused count; a credit converted from another
 * currency shows what it was and at what rate.
 */
function labelCreditShare(
	creditShare: CreditShare,
	creditTimeUnit: CreditTimeUnit,
): string {
	const labelParts: string[] = [];
	const countedUnitName = COUNTED_UNIT_NAMES[creditTimeUnit];

	if (countedUnitName !== undefined) {
		labelParts.push(
			`${creditShare.unusedUnits} of ${creditShare.periodUnits}`
			+ ` ${countedUnitName}`,
		);
	}

	if (creditShare.exchangeRate !== null) {
		labelParts.push(
			`${formatCents(creditShare.sourceCents)}`
			+ ` ${creditShare.sourceCurrency}`
			+ ` at ${new Big(creditShare.exchangeRate.soldEurRate)
				.div(creditShare.exchangeRate.sourceEurRate)
				.toFixed(4)}`,
		);
	}

	const shareLabel = `Unused time of plan ${creditShare.planName}`;

	return labelParts.length === 0
		? shareLabel
		: `${shareLabel} (${labelParts.join(', ')})`;
}

function formatDay(periodDate: Date): string {
	return periodDate.toISOString().slice(0, 10);
}

function formatCents(amountCents: number): string {
	return (amountCents / 100).toFixed(2);
}
