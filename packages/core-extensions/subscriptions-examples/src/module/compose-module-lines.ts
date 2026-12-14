export type ExamplesPlan = {
	code: string;
	name: string;
	amount: string | number;
	currency: string;
	interval: string | Record<string, number>;
	beneficiaries_max: number | null;
	features?: unknown;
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
	access_granted?: boolean;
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
 * The period of the price button clicked last and the amount typed or slid:
 * the slider follows that period, the pick reads only its plans.
 */
export type BillingChoice = {
	pickedPeriod: BillingPeriod;
	amountText: string;
};

/** A price button picks its plan's period and resets the amount to its price. */
export function clickPricePlan(examplesPlan: ExamplesPlan): BillingChoice {
	return {
		pickedPeriod: readBillingPeriod(examplesPlan),
		amountText: String(readPlanCents(examplesPlan) / 100),
	};
}

/** The highest plan of the picked period the amount unlocks. */
export function pickChosenPlan(
	examplesPlans: ExamplesPlan[],
	billingChoice: BillingChoice,
): AmountPick | null {
	return pickAmountPlan(
		filterPeriodPlans(examplesPlans, billingChoice.pickedPeriod),
		readAmountCents(billingChoice.amountText),
	);
}

/** Monthly 50 € on top ends at 60, yearly 500 € at 600. */
export function readPeriodSliderEnd(
	examplesPlans: ExamplesPlan[],
	billingPeriod: BillingPeriod,
): number {
	return readSliderEndAmount(filterPeriodPlans(examplesPlans, billingPeriod));
}

const CURRENCY_SIGNS: Record<string, string> = {
	EUR: '€',
	USD: '$',
	GBP: '£',
};

/** `€` for EUR; a currency with no sign shows its code. */
export function readCurrencySign(currencyCode: string): string {
	return CURRENCY_SIGNS[currencyCode] ?? currencyCode;
}

const PERIOD_SHORT_UNITS: Record<BillingPeriod, string> = {
	monthly: 'mo',
	yearly: 'yr',
};

const PERIOD_LONG_UNITS: Record<BillingPeriod, string> = {
	monthly: 'month',
	yearly: 'year',
};

/** `25 € / mo`, `250 € / yr`: the cents only when the price has some. */
export function composePriceButtonLabel(examplesPlan: ExamplesPlan): string {
	const planCents = readPlanCents(examplesPlan);

	const priceText = planCents % 100 === 0
		? String(planCents / 100)
		: formatAmount(planCents / 100);

	return `${priceText} ${readCurrencySign(examplesPlan.currency)}`
		+ ` / ${PERIOD_SHORT_UNITS[readBillingPeriod(examplesPlan)]}`;
}

/** What the amount input appends: `€ / month`, `€ / year`. */
export function composeAmountUnit(
	currencyCode: string,
	billingPeriod: BillingPeriod,
): string {
	return `${readCurrencySign(currencyCode)}`
		+ ` / ${PERIOD_LONG_UNITS[billingPeriod]}`;
}

/** A plan with no features lists none; any other shape is refused by name. */
export function readPlanFeatures(examplesPlan: ExamplesPlan): string[] {
	const planFeatures = examplesPlan.features;

	if (planFeatures === undefined || planFeatures === null) {
		return [];
	}

	const isFeatureList = Array.isArray(planFeatures)
		&& planFeatures.every((planFeature) => typeof planFeature === 'string');

	if (!isFeatureList) {
		throw new Error(
			`Plan ${JSON.stringify(examplesPlan.code)} lists features`
			+ ` ${JSON.stringify(planFeatures)}, not an array of strings`,
		);
	}

	return planFeatures;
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

/** A card lists its monthly plan's features, or its yearly one's alone. */
export function readCardFeatures(planCard: PlanCard): string[] {
	const listedPlan = planCard.periodPlans.monthly ?? planCard.periodPlans.yearly;

	return listedPlan === undefined
		? []
		: readPlanFeatures(listedPlan);
}

/** A grey mark behind the slider at a plan price, its label under it. */
export type PriceMark = {
	markLabel: string;
	markPercent: number;
};

/** One mark per plan price of the picked period, where its needle would sit. */
export function readPriceMarks(
	examplesPlans: ExamplesPlan[],
	billingPeriod: BillingPeriod,
): PriceMark[] {
	const sliderEndAmount = readPeriodSliderEnd(examplesPlans, billingPeriod);

	return filterPeriodPlans(examplesPlans, billingPeriod).map((examplesPlan) => {
		const markAmount = readPlanCents(examplesPlan) / 100;

		return {
			markLabel: `${markAmount} ${readCurrencySign(examplesPlan.currency)}`,
			markPercent: sliderEndAmount === 0
				? 0
				: Math.min(markAmount / sliderEndAmount, 1) * 100,
		};
	});
}

/** The range thumb's width: its center runs from half of it to W minus half. */
const THUMB_WIDTH = 8;

/** Where a needle at that percent sits: `thumb/2 + percent × (100% − thumb)`. */
export function readMarkLeft(markPercent: number): string {
	const thumbOffset = THUMB_WIDTH / 2 - markPercent * THUMB_WIDTH / 100;

	return `calc(${markPercent}% + ${thumbOffset}px)`;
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

/**
 * The plans stay offered while every live subscription ends at its period
 * end: a user who cancelled can subscribe again, charged now.
 */
export function hasNoRenewingSubscription(
	liveSubscriptions: MineSubscription[],
): boolean {
	return liveSubscriptions.every((liveSubscription) => {
		return liveSubscription.cancel_at_period_end;
	});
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

/** The checkout this tab paid, kept in sessionStorage until access shows. */
export type PaidCheckout = {
	subscription: number;
	provider: string;
	plan: string;
	custom_amount?: string;
};

export function readPaidCheckout(storedText: string | null): PaidCheckout | null {
	if (storedText === null) {
		return null;
	}

	const paidCheckout = JSON.parse(storedText) as Partial<PaidCheckout>;

	if (typeof paidCheckout?.subscription !== 'number'
		|| typeof paidCheckout.provider !== 'string'
		|| typeof paidCheckout.plan !== 'string') {
		throw new Error(`Unreadable paid checkout ${JSON.stringify(storedText)}`);
	}

	return paidCheckout as PaidCheckout;
}

export const ACTIVATION_STEP_LABELS = [
	'Payment received',
	'Subscription active',
	'Access granted',
];

export const UNPAID_ACTIVATION_LINE = 'The payment was not completed.';

export const SLOW_ACTIVATION_LINE = 'Your payment is still being processed.'
	+ ' Refresh this page in a few minutes.';

export const SLOW_ACCESS_LINE = 'Your payment went through and your'
	+ ' subscription is active. Access is taking longer than usual: you can'
	+ ' close this window, it will turn on by itself within a few minutes.';

/** About 30 s of polls for the subscription to turn active. */
export const ACTIVATION_TRIES_MAX = 20;

export type ActivationFailure = {
	kind: 'unpaid' | 'request' | 'slow';
	message: string;
};

/**
 * How many of the three steps are done, and the current one's failure. A wait
 * notice tells a late access, still polled.
 */
export type ActivationProgress = {
	doneSteps: number;
	failure: ActivationFailure | null;
	waitNotice?: string;
};

const UNPAID_CHECKOUT_STATUSES = ['expired', 'canceled'];

/** A paid payment found and queued, or a row the webhook already synced. */
export function readConfirmProgress(confirmAnswer: {
	status: string;
	sync_queued: boolean;
}): ActivationProgress {
	if (UNPAID_CHECKOUT_STATUSES.includes(confirmAnswer.status)) {
		return {
			doneSteps: 0,
			failure: { kind: 'unpaid', message: UNPAID_ACTIVATION_LINE },
		};
	}

	return {
		doneSteps: confirmAnswer.status !== 'pending' || confirmAnswer.sync_queued
			? 1
			: 0,
		failure: null,
	};
}

export function readMineProgress(
	mineSubscriptions: MineSubscription[],
	subscriptionId: number,
): ActivationProgress {
	const paidSubscription = mineSubscriptions.find((mineSubscription) => {
		return mineSubscription.id === subscriptionId
			&& mineSubscription.status === 'active';
	});

	if (paidSubscription === undefined) {
		return { doneSteps: 1, failure: null };
	}

	return {
		doneSteps: paidSubscription.access_granted === true
			? 3
			: 2,
		failure: null,
	};
}

/**
 * Out of tries before the subscription shows active: the slow failure. Active
 * with no access yet: a wait notice, the polls going on until it turns on.
 */
export function readTriedProgress(
	activationProgress: ActivationProgress,
	activationTries: number,
): ActivationProgress {
	if (activationProgress.failure !== null
		|| activationProgress.doneSteps >= 3
		|| activationTries < ACTIVATION_TRIES_MAX) {
		return activationProgress;
	}

	if (activationProgress.doneSteps === 2) {
		return { doneSteps: 2, failure: null, waitNotice: SLOW_ACCESS_LINE };
	}

	return {
		doneSteps: activationProgress.doneSteps,
		failure: { kind: 'slow', message: SLOW_ACTIVATION_LINE },
	};
}

export type ActivationStep = {
	label: string;
	stepState: 'waiting' | 'current' | 'done' | 'failed';
};

export function composeActivationSteps(
	activationProgress: ActivationProgress,
): ActivationStep[] {
	return ACTIVATION_STEP_LABELS.map((stepLabel, stepIndex) => {
		if (stepIndex < activationProgress.doneSteps) {
			return { label: stepLabel, stepState: 'done' };
		}

		if (stepIndex > activationProgress.doneSteps) {
			return { label: stepLabel, stepState: 'waiting' };
		}

		return {
			label: stepLabel,
			stepState: activationProgress.failure === null
				? 'current'
				: 'failed',
		};
	});
}

export function isActivationFinished(
	activationProgress: ActivationProgress,
): boolean {
	return activationProgress.failure !== null
		|| activationProgress.doneSteps === ACTIVATION_STEP_LABELS.length;
}

/** A finished activation, or a late access the payer may leave to turn on. */
export function isActivationClosable(
	activationProgress: ActivationProgress,
): boolean {
	return isActivationFinished(activationProgress)
		|| activationProgress.waitNotice !== undefined;
}

const PROVIDER_LABELS: Record<string, string> = {
	mollie: 'Mollie',
	stripe: 'Stripe',
};

export function composeProviderLabel(providerName: string): string {
	const providerLabel = PROVIDER_LABELS[providerName];

	if (providerLabel === undefined) {
		throw new Error(`Unknown provider ${JSON.stringify(providerName)}`);
	}

	return providerLabel;
}

export function readOtherProvider(providerName: string): string {
	composeProviderLabel(providerName);

	return providerName === 'mollie'
		? 'stripe'
		: 'mollie';
}

export type CheckoutPreview = {
	currency: string;
	lines: { label: string; amount: string }[];
	due_today: string;
	due_today_period: { start: string; end: string };
	due_today_note?: string;
	credited_at: string;
};

/**
 * What the user sees before leaving for the provider: the plan's first
 * period, the extra paid above its price, each ending subscription's unused
 * time, then what is due today.
 */
export function composePreviewLines(
	checkoutPreview: CheckoutPreview,
): { label: string; amountText: string }[] {
	const currencySign = readCurrencySign(checkoutPreview.currency);

	return [
		...checkoutPreview.lines,
		{
			label: `Due today, for ${checkoutPreview.due_today_period.start}`
				+ ` → ${checkoutPreview.due_today_period.end}`,
			amount: checkoutPreview.due_today,
		},
	].map((previewLine) => {
		return {
			label: previewLine.label,
			amountText: `${previewLine.amount} ${currencySign}`,
		};
	});
}
