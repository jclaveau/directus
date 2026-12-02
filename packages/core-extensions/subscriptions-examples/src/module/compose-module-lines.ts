export type ExamplesPlan = {
	code: string;
	name: string;
	amount: string | number;
	currency: string;
	interval: string | Record<string, number>;
	beneficiaries_max: number | null;
};

/** One row of `GET /subscriptions/mine`; managers also get the price. */
export type MineSubscription = {
	id: number;
	plan: { code: string; name: string };
	provider: string;
	status: string;
	current_period_end: string | null;
	cancel_at_period_end: boolean;
	roles: string[];
	amount?: string;
	currency?: string;
	beneficiaries?: string[];
};

/** One row of `GET /subscriptions/:id/invoices`. */
export type SubscriptionInvoice = {
	provider: string;
	provider_reference: string;
	status: string;
	amount: string;
	currency: string;
	date_issued: string;
	date_paid: string | null;
	hosted_url: string | null;
	pdf_url: string | null;
};

export const NO_SUBSCRIPTION_LINE = 'You have no subscription';

export const NO_INVOICE_LINE = 'No invoice yet';

export const PROVIDER_ADVICE_LINE = 'We favour Mollie, a European payment'
	+ ' provider; its in-page checkout is still young. If it fails, pay with'
	+ ' Stripe.';

const ENDED_STATUSES = ['canceled', 'expired', 'incomplete_expired'];

export function formatInterval(
	planInterval: ExamplesPlan['interval'],
): string {
	const { months = 0, days = 0 } = typeof planInterval === 'string'
		? JSON.parse(planInterval) as Record<string, number>
		: planInterval;

	if (months === 12 && days === 0) {
		return 'year';
	}

	if (days === 0) {
		return months === 1
? 'month'
: `${months} months`;
	}

	if (months === 0) {
		return days === 1
? 'day'
: `${days} days`;
	}

	return `${months} months ${days} days`;
}

export function formatAmount(planAmount: string | number): string {
	return Number(planAmount)
		.toFixed(2);
}

// What a user may type in the amount field: whole units, or up to 2 decimals
// after a dot or a comma.
const TYPED_AMOUNT = /^(\d+)(?:[.,](\d{0,2}))?$/;

/**
 * The checkout takes "14.90" only; "12", "12.5" and "12,5" are padded to it.
 * Any other text goes out as typed, for the checkout to refuse it by name.
 */
export function normalizeCustomAmount(amountText: string): string {
	const trimmedAmount = amountText.trim();
	const amountMatch = TYPED_AMOUNT.exec(trimmedAmount);

	if (amountMatch === null) {
		return trimmedAmount;
	}

	const [, wholePart, decimalPart = ''] = amountMatch;

	return `${wholePart}.${decimalPart.padEnd(2, '0')}`;
}

const CHECKOUT_AMOUNT = /^(\d+)\.(\d{2})$/;

/** "30", "30.5" and "30,50" read as 3050 cents; any other text as null. */
export function readAmountCents(amountText: string): number | null {
	const amountMatch = CHECKOUT_AMOUNT.exec(normalizeCustomAmount(amountText));

	if (amountMatch === null) {
		return null;
	}

	return Number(amountMatch[1]) * 100 + Number(amountMatch[2]);
}

export function readPlanCents(examplesPlan: ExamplesPlan): number {
	return Math.round(Number(examplesPlan.amount) * 100);
}

/** The slider's end: the top plan's price plus 20 %, up to the next ten. */
export function readSliderEndAmount(examplesPlans: ExamplesPlan[]): number {
	const topAmount = Math.max(0, ...examplesPlans.map((examplesPlan) => {
		return Number(examplesPlan.amount);
	}));

	return Math.ceil(topAmount * 1.2 / 10) * 10;
}

export function isUnlockedPlan(
	examplesPlan: ExamplesPlan,
	amountCents: number | null,
): boolean {
	return amountCents !== null && readPlanCents(examplesPlan) <= amountCents;
}

export type AmountPick = {
	pickedPlan: ExamplesPlan;
	extraCents: number;
};

/** The highest plan the amount unlocks; what is above its price is extra. */
export function pickAmountPlan(
	examplesPlans: ExamplesPlan[],
	amountCents: number | null,
): AmountPick | null {
	const unlockedPlans = examplesPlans.filter((examplesPlan) => {
		return isUnlockedPlan(examplesPlan, amountCents);
	});

	if (amountCents === null || unlockedPlans.length === 0) {
		return null;
	}

	const pickedPlan = unlockedPlans.reduce((topPlan, examplesPlan) => {
		return readPlanCents(examplesPlan) > readPlanCents(topPlan)
			? examplesPlan
			: topPlan;
	});

	return {
		pickedPlan,
		extraCents: amountCents - readPlanCents(pickedPlan),
	};
}

export type BillingPeriod = 'monthly' | 'yearly';

export const BILLING_PERIODS: BillingPeriod[] = ['monthly', 'yearly'];

/** A plan billed each month is monthly, each 12 months yearly. */
export function readBillingPeriod(examplesPlan: ExamplesPlan): BillingPeriod {
	const intervalText = formatInterval(examplesPlan.interval);

	if (intervalText === 'month') {
		return 'monthly';
	}

	if (intervalText === 'year') {
		return 'yearly';
	}

	throw new Error(
		`Plan ${JSON.stringify(examplesPlan.code)} bills every`
		+ ` ${JSON.stringify(intervalText)}, neither monthly nor yearly`,
	);
}

export function filterPeriodPlans(
	examplesPlans: ExamplesPlan[],
	billingPeriod: BillingPeriod,
): ExamplesPlan[] {
	return examplesPlans.filter((examplesPlan) => {
		return readBillingPeriod(examplesPlan) === billingPeriod;
	});
}

/**
 * Each slider's own amount and the period touched last, by its slider, its
 * input or a card's period button: that period decides the pick.
 */
export type BillingChoice = {
	touchedPeriod: BillingPeriod;
	periodAmounts: Record<BillingPeriod, string>;
};

export function slidePeriodAmount(
	billingChoice: BillingChoice,
	billingPeriod: BillingPeriod,
	amountText: string,
): BillingChoice {
	return {
		touchedPeriod: billingPeriod,
		periodAmounts: {
			...billingChoice.periodAmounts,
			[billingPeriod]: amountText,
		},
	};
}

/** The clicked plan's slider moves to its price; its period is touched. */
export function clickPeriodPlan(
	billingChoice: BillingChoice,
	examplesPlan: ExamplesPlan,
): BillingChoice {
	return slidePeriodAmount(
		billingChoice,
		readBillingPeriod(examplesPlan),
		String(readPlanCents(examplesPlan) / 100),
	);
}

/** The highest plan of the touched period its slider's amount unlocks. */
export function pickTouchedPlan(
	examplesPlans: ExamplesPlan[],
	billingChoice: BillingChoice,
): AmountPick | null {
	const { touchedPeriod, periodAmounts } = billingChoice;

	return pickAmountPlan(
		filterPeriodPlans(examplesPlans, touchedPeriod),
		readAmountCents(periodAmounts[touchedPeriod]),
	);
}

/** One card per plan name, holding its plan of each period. */
export type PlanCard = {
	cardName: string;
	periodPlans: Partial<Record<BillingPeriod, ExamplesPlan>>;
};

/** The cards in the order their names first come in the plans. */
export function groupPlanCards(examplesPlans: ExamplesPlan[]): PlanCard[] {
	const planCards: PlanCard[] = [];

	for (const examplesPlan of examplesPlans) {
		let planCard = planCards.find((namedCard) => {
			return namedCard.cardName === examplesPlan.name;
		});

		if (planCard === undefined) {
			planCard = { cardName: examplesPlan.name, periodPlans: {} };
			planCards.push(planCard);
		}

		planCard.periodPlans[readBillingPeriod(examplesPlan)] = examplesPlan;
	}

	return planCards;
}

/**
 * Where the hovered plan's needle sits on a period's slider, as a percent of
 * the slider; null when no plan of that period is hovered.
 */
export function readHoverNeedlePercent(
	hoveredPlan: ExamplesPlan | null,
	billingPeriod: BillingPeriod,
	sliderEndAmount: number,
): number | null {
	if (hoveredPlan === null
		|| readBillingPeriod(hoveredPlan) !== billingPeriod
		|| sliderEndAmount === 0) {
		return null;
	}

	const hoveredAmount = readPlanCents(hoveredPlan) / 100;

	return Math.min(hoveredAmount / sliderEndAmount, 1) * 100;
}

export const NO_PICK_LINE = 'No plan unlocked at this amount';

/** `Team monthly, with 10.00 EUR extra`, or the plan alone at its price. */
export function composePickLine(amountPick: AmountPick | null): string {
	if (amountPick === null) {
		return NO_PICK_LINE;
	}

	const { pickedPlan, extraCents } = amountPick;
	const periodPlanName = `${pickedPlan.name} ${readBillingPeriod(pickedPlan)}`;

	if (extraCents === 0) {
		return periodPlanName;
	}

	return `${periodPlanName}, with ${formatAmount(extraCents / 100)}`
		+ ` ${pickedPlan.currency} extra`;
}

export function composePlanLine(examplesPlan: ExamplesPlan): string {
	const priceLine = `${examplesPlan.name} ${formatAmount(examplesPlan.amount)}`
		+ ` ${examplesPlan.currency} / ${formatInterval(examplesPlan.interval)}`;

	// A policy that hides the column leaves the seats out rather than guess.
	if (examplesPlan.beneficiaries_max === null) {
		return priceLine;
	}

	return `${priceLine} · ${examplesPlan.beneficiaries_max}`
		+ ` seat${examplesPlan.beneficiaries_max === 1
			? ''
			: 's'}`;
}

/**
 * Mollie marks a cancelled subscription `canceled` at once, while the bundle
 * keeps its access until `current_period_end`: it stays shown till then.
 */
export function isLiveSubscription(
	mineSubscription: MineSubscription,
	checkedAt: Date,
): boolean {
	if (mineSubscription.status === 'canceled'
		&& mineSubscription.cancel_at_period_end
		&& mineSubscription.current_period_end !== null) {
		return new Date(mineSubscription.current_period_end) > checkedAt;
	}

	return !ENDED_STATUSES.includes(mineSubscription.status);
}

export function isManaged(mineSubscription: MineSubscription): boolean {
	return mineSubscription.roles.includes('manager');
}

export function composeSeatLine(
	seatCount: number,
	seatMax: number | null,
): string {
	if (seatMax === null) {
		return `Beneficiaries: ${seatCount}`;
	}

	return `Beneficiaries: ${seatCount} of ${seatMax}`
		+ ` seat${seatMax === 1
? ''
: 's'}`;
}

/**
 * What the module shows of one subscription, the lines before its
 * beneficiaries' emails; `subscriptionPlan` is undefined when the user cannot
 * read the plan.
 */
export function composeSubscriptionLines(
	mineSubscription: MineSubscription,
	subscriptionPlan: ExamplesPlan | undefined,
): string[] {
	const subscriptionLines = [
		`#${mineSubscription.id} ${mineSubscription.plan.name}`
		+ ` · ${mineSubscription.status}`,
	];

	if (isManaged(mineSubscription) && subscriptionPlan !== undefined) {
		subscriptionLines.push(
			`${formatAmount(mineSubscription.amount ?? subscriptionPlan.amount)}`
			+ ` ${mineSubscription.currency ?? subscriptionPlan.currency}`
			+ ` / ${formatInterval(subscriptionPlan.interval)}`,
		);
	}

	if (mineSubscription.current_period_end !== null) {
		const periodDay = mineSubscription.current_period_end.slice(0, 10);

		subscriptionLines.push(mineSubscription.cancel_at_period_end
			? `Ends on ${periodDay}`
			: `Renews on ${periodDay}`);
	}

	if (isManaged(mineSubscription)) {
		subscriptionLines.push(composeSeatLine(
			mineSubscription.beneficiaries?.length ?? 0,
			subscriptionPlan?.beneficiaries_max ?? null,
		));
	}

	return subscriptionLines;
}

/** `2026-11-23 · 25.00 EUR · paid`, the day it was issued. */
export function composeInvoiceLine(
	subscriptionInvoice: SubscriptionInvoice,
): string {
	return `${subscriptionInvoice.date_issued.slice(0, 10)}`
		+ ` · ${formatAmount(subscriptionInvoice.amount)}`
		+ ` ${subscriptionInvoice.currency} · ${subscriptionInvoice.status}`;
}
