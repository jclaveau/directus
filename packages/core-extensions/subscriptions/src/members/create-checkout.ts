import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import type { Knex } from 'knex';
import type {
	CheckoutStart,
	SubscriptionProvider,
	SubscriptionProviders,
} from '../providers/types.js';
import { enqueueSync } from '../queue/sync-queue.js';
import { readPlanInterval } from '../sync/sync-subscription.js';
import { addBeneficiary } from './add-beneficiary.js';
import { addManager } from './add-manager.js';
import { createPendingSubscription } from './create-pending-subscription.js';
import {
	expireCheckoutPage,
	expirePendingCheckout,
	type PendingCheckout,
	refuseCheckoutInProgress,
	selectPendingCheckout,
} from './expire-pending-checkout.js';
import { readCreditRefunds } from './read-credit-refunds.js';
import {
	type CreditRefunds,
	type CreditTimeUnit,
	readSoldCredit,
} from './read-resubscribe-credit.js';

export type CheckoutCreate = {
	creditTimeUnit: CreditTimeUnit;
	database: Knex;
	enabledProviders: SubscriptionProviders;
	checkoutUrlAllowList: URL[];
	userId: string | null;
	requestBody: unknown;
	logger: { warn: (message: string) => void };
};

/** A `client_token` mounts the provider's form in the page, a `url` leaves it. */
export type CreatedCheckout =
	| { subscription: number; url: string }
	| {
		subscription: number;
		client_token: string;
		publishable_key: string | null;
	};

type CheckoutPayload = {
	planCode: unknown;
	providerName: string;
	customAmount: string | null;
	redirectUrl: string;
	creditedAt: Date;
};

type SoldPlan = {
	id: number;
	code: string;
	name: string;
	status: string;
	amount: number | string;
	currency: string;
	interval: string;
	beneficiaries_max: number;
};

type CheckoutCreditTake = {
	payerId: string;
	creditedIds: number[];
};

type CreditRowInsert = {
	credited_subscription: number;
	amount: string;
	exchange_rate: number | null;
};

const CHECKOUT_AMOUNT = /^\d+\.\d{2}$/;

/** A forged `credited_at` gains at most this much unused time. */
const CREDITED_AT_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * `POST /subscriptions/checkout`: the payer manages and benefits from the
 * pending row the provider's page pays for. The provider is called past the
 * commit, so its page never names a rolled-back row.
 */
export async function createCheckout({
	creditTimeUnit,
	database,
	enabledProviders,
	checkoutUrlAllowList,
	userId,
	requestBody,
	logger,
}: CheckoutCreate): Promise<CreatedCheckout> {
	if (userId === null) {
		throw new ForbiddenError();
	}

	const checkoutPayload = readCheckoutPayload(
		requestBody,
		enabledProviders,
		checkoutUrlAllowList,
	);

	const subscriptionProvider = enabledProviders.get(
		checkoutPayload.providerName,
	) as SubscriptionProvider;

	const { creditedAt } = checkoutPayload;

	// Provider calls stay out of the transaction. The payer's last checkout
	// replaces any page still open: one pending row per payer.
	const replacedCheckouts: PendingCheckout[] = await selectPendingCheckout(
		database,
	)
		.where('payer', userId)
		.orderBy('id');

	for (const replacedCheckout of replacedCheckouts) {
		const paidResourceId = await expireCheckoutPage(
			enabledProviders,
			replacedCheckout,
		);

		// Its webhook may never come: no sweep finds a Stripe row's payment.
		if (paidResourceId !== null) {
			await enqueueSync(database, {
				provider: replacedCheckout.provider,
				resourceId: paidResourceId,
			});

			throw new InvalidPayloadError({
				reason: `Pending subscription ${JSON.stringify(replacedCheckout.id)}`
					+ ' is paid and being activated: wait for it to finish before'
					+ ' changing your subscriptions',
			});
		}
	}

	const creditRefunds = await readCreditRefunds(database, {
		enabledProviders,
		payerId: userId,
		creditedAt,
		logger,
	});

	const checkoutStart = await database.transaction(async (trx) => {
		return await storePendingCheckout(trx, {
			userId,
			creditTimeUnit,
			checkoutPayload,
			creditedAt,
			creditRefunds,
			replacedIds: replacedCheckouts.map((replacedCheckout) => {
				return replacedCheckout.id;
			}),
		});
	});

	const checkoutPage = await subscriptionProvider
		.createCheckout(checkoutStart)
		.catch(async (providerError: unknown) => {
			// No payment page counts this credit off: a next checkout may take it.
			await database('subscription_credits')
				.where('subscription', checkoutStart.directusSubscription)
				.whereNull('date_applied')
				.delete();

			throw providerError;
		});

	// The confirm and the reconcile find the payment among this customer's.
	if (checkoutPage.providerCustomerId !== undefined) {
		await database('subscriptions')
			.where('id', checkoutStart.directusSubscription)
			.update({ provider_customer_id: checkoutPage.providerCustomerId });
	}

	if ('clientToken' in checkoutPage) {
		return {
			subscription: checkoutStart.directusSubscription,
			client_token: checkoutPage.clientToken,
			publishable_key: checkoutPage.publishableKey,
		};
	}

	if (checkoutPage.inPageRefusal !== null) {
		logger.warn(
			`${JSON.stringify(checkoutPayload.providerName)} refused the in-page`
			+ ` checkout of subscription`
			+ ` ${JSON.stringify(checkoutStart.directusSubscription)}, sent to its`
			+ ` page instead: ${JSON.stringify(checkoutPage.inPageRefusal)}`,
		);
	}

	return {
		subscription: checkoutStart.directusSubscription,
		url: checkoutPage.url,
	};
}

function readCheckoutPayload(
	requestBody: unknown,
	enabledProviders: SubscriptionProviders,
	checkoutUrlAllowList: URL[],
): CheckoutPayload {
	const payloadFields: Record<string, unknown> = typeof requestBody === 'object'
		&& requestBody !== null
		? requestBody as Record<string, unknown>
		: {};

	const {
		plan: planCode,
		provider: providerName,
		custom_amount: customAmount,
		redirect_url: redirectUrl,
		credited_at: creditedAt,
	} = payloadFields;

	// Before the other fields, as the preview: a provider not enabled is named
	// first.
	const enabledName = readEnabledProviderName(providerName, enabledProviders);
	const checkedAmount = readCustomAmount(customAmount);

	if (!isAllowedRedirect(redirectUrl, checkoutUrlAllowList)) {
		throw new InvalidPayloadError({
			reason: `URL ${JSON.stringify(redirectUrl ?? null)} can't be used to`
				+ ' return from a checkout',
		});
	}

	return {
		planCode,
		providerName: enabledName,
		customAmount: checkedAmount,
		redirectUrl,
		creditedAt: readCreditedAt(creditedAt),
	};
}

/**
 * The preview's time, so the checkout credits what the preview showed; now
 * when the payload names none.
 */
function readCreditedAt(creditedAt: unknown): Date {
	const checkedAt = new Date();

	if (creditedAt === undefined || creditedAt === null) {
		return checkedAt;
	}

	const creditedTime = typeof creditedAt === 'string'
		? Date.parse(creditedAt)
		: Number.NaN;

	if (Number.isNaN(creditedTime)) {
		throw new InvalidPayloadError({
			reason: '"credited_at" must be an ISO time like'
				+ ` "2026-12-08T23:50:00.000Z", got ${JSON.stringify(creditedAt)}`,
		});
	}

	if (creditedTime > checkedAt.getTime()) {
		throw new InvalidPayloadError({
			reason: `"credited_at" ${JSON.stringify(creditedAt)} is in the future`,
		});
	}

	if (checkedAt.getTime() - creditedTime > CREDITED_AT_MAX_AGE_MS) {
		throw new InvalidPayloadError({
			reason: '"credited_at" is more than 1 hour old',
		});
	}

	return new Date(creditedTime);
}

/** The checkout's and the preview's one answer to a provider not enabled. */
export function readEnabledProviderName(
	providerName: unknown,
	enabledProviders: SubscriptionProviders,
): string {
	const providerNames = [...enabledProviders.keys()].sort();

	if (typeof providerName !== 'string'
		|| !providerNames.includes(providerName)) {
		throw new InvalidPayloadError({
			reason: `"provider" must be one of ${JSON.stringify(providerNames)},`
				+ ` got ${JSON.stringify(providerName ?? null)}`,
		});
	}

	return providerName;
}

/** Origin and path: a query string or a fragment never widens the list. */
function isAllowedRedirect(
	redirectUrl: unknown,
	checkoutUrlAllowList: URL[],
): redirectUrl is string {
	if (typeof redirectUrl !== 'string' || !URL.canParse(redirectUrl)) {
		return false;
	}

	const parsedRedirect = new URL(redirectUrl);

	return checkoutUrlAllowList.some((allowedUrl) => {
		return allowedUrl.origin === parsedRedirect.origin
			&& allowedUrl.pathname === parsedRedirect.pathname;
	});
}

/**
 * The pending rows the payer's checkout replaces expire, their credit taken
 * anew by the row it stores.
 */
async function storePendingCheckout(
	trx: Knex,
	{
		userId,
		creditTimeUnit,
		checkoutPayload,
		creditedAt,
		creditRefunds,
		replacedIds,
	}: {
		userId: string;
		creditTimeUnit: CreditTimeUnit;
		checkoutPayload: CheckoutPayload;
		creditedAt: Date;
		creditRefunds: CreditRefunds;
		replacedIds: number[];
	},
): Promise<CheckoutStart> {
	const { planCode, providerName, customAmount, redirectUrl } = checkoutPayload;
	const soldPlan = await readSoldPlan(trx, planCode);

	await expireReplacedCheckouts(trx, { payerId: userId, replacedIds });

	const planCents = readAmountCents(soldPlan.amount);
	const soldCents = readSoldCents(soldPlan.amount, customAmount);

	const storedAmount = soldCents === planCents
		? null
		: formatAmountCents(soldCents);

	const payerUser = await trx('directus_users')
		.select('email')
		.where('id', userId)
		.first();

	// What a subscription ending at its period end still owes the payer comes
	// off this one; the activation ends that subscription.
	const { creditCents, creditShares } = await readSoldCredit(trx, {
		creditTimeUnit,
		payerId: userId,
		currency: soldPlan.currency,
		creditedAt,
		creditRefunds,
		soldCents,
		lockCreditedRows: true,
	});

	// Its activation converts at each row's rate day, however old by then.
	const creditRows: CreditRowInsert[] = creditShares
		.filter((creditShare) => {
			return creditShare.creditCents > 0;
		})
		.map((creditShare) => {
			return {
				credited_subscription: creditShare.subscriptionId,
				amount: formatAmountCents(creditShare.creditCents),
				exchange_rate: creditShare.exchangeRateId,
			};
		});

	const checkoutCreditTake: CheckoutCreditTake = {
		payerId: userId,
		creditedIds: creditRows.map((creditRow) => {
			return creditRow.credited_subscription;
		}),
	};

	if (checkoutCreditTake.creditedIds.length > 0) {
		await refuseTakenCredit(trx, checkoutCreditTake);
		await refuseUnseatedBeneficiaries(trx, soldPlan, checkoutCreditTake);
	}

	const directusSubscription = await createPendingSubscription(trx, {
		plan: soldPlan.id,
		provider: providerName,
		checkoutColumns: {
			payer: userId,
			custom_amount: storedAmount,
		},
	});

	await addManager(trx, { subscription: directusSubscription, user: userId });

	await addBeneficiary(trx, {
		subscription: directusSubscription,
		user: userId,
	});

	if (creditRows.length > 0) {
		await insertCreditRows(trx, {
			checkoutCreditTake,
			takingId: directusSubscription,
			creditRows,
		});
	}

	return {
		directusSubscription,
		payerEmail: payerUser.email,
		amount: {
			currency: soldPlan.currency.toUpperCase(),
			value: formatAmountCents(soldCents),
		},
		interval: readPlanInterval(soldPlan),
		planName: soldPlan.name,
		redirectUrl,
		...creditCents === 0
			? {}
			: { creditCents },
	};
}

/**
 * A pending row stored since the pages were expired has a page still open: the
 * payer checks out again, which expires it too.
 */
async function expireReplacedCheckouts(
	trx: Knex,
	{ payerId, replacedIds }: { payerId: string; replacedIds: number[] },
): Promise<void> {
	const pendingCheckouts: PendingCheckout[] = await selectPendingCheckout(trx)
		.where('payer', payerId)
		.orderBy('id');

	for (const pendingCheckout of pendingCheckouts) {
		if (!replacedIds.includes(pendingCheckout.id)) {
			refuseCheckoutInProgress(pendingCheckout.id);
		}

		await expirePendingCheckout(trx, pendingCheckout.id);
	}
}

/**
 * Two rows would each promise the same unused time: a row a payment bound
 * keeps its credit until its sync applies it, the checkout waits. A pending
 * row whose provider call failed took its credit back.
 */
async function refuseTakenCredit(
	trx: Knex,
	{ creditedIds }: Pick<CheckoutCreditTake, 'creditedIds'>,
): Promise<void> {
	const takenCredit = await trx('subscription_credits')
		.select('subscription', 'credited_subscription')
		.whereIn('credited_subscription', creditedIds)
		.whereNull('date_applied')
		.orderBy('id')
		.first();

	if (takenCredit !== undefined) {
		throw new InvalidPayloadError({
			reason: `Pending subscription ${JSON.stringify(takenCredit.subscription)}`
				+ ' already takes the credit of subscription'
				+ ` ${JSON.stringify(takenCredit.credited_subscription)}`,
		});
	}
}

/**
 * A concurrent checkout of the same credit, past `refuseTakenCredit`, hits
 * the unique index of unapplied credits: it is refused alike once that one
 * commits. The savepoint keeps the transaction usable for that read.
 */
async function insertCreditRows(
	trx: Knex,
	{ checkoutCreditTake, takingId, creditRows }: {
		checkoutCreditTake: CheckoutCreditTake;
		takingId: number;
		creditRows: CreditRowInsert[];
	},
): Promise<void> {
	try {
		await trx.transaction(async (creditSavepoint) => {
			await creditSavepoint('subscription_credits').insert(
				creditRows.map((creditRow) => {
					return { subscription: takingId, ...creditRow };
				}),
			);
		});
	}
	catch (insertError) {
		await refuseTakenCredit(trx, checkoutCreditTake);

		throw insertError;
	}
}

/**
 * The activation moves the credited subscriptions' beneficiaries to the new
 * one, where the payer already sits: each user takes one seat.
 */
async function refuseUnseatedBeneficiaries(
	trx: Knex,
	soldPlan: SoldPlan,
	{ payerId, creditedIds }: CheckoutCreditTake,
): Promise<void> {
	const creditedBeneficiaries = await trx('subscription_beneficiaries')
		.distinct('user')
		.whereIn('subscription', creditedIds)
		.whereNotNull('user');

	const seatedUsers = new Set([
		payerId,
		...creditedBeneficiaries.map((creditedBeneficiary) => {
			return creditedBeneficiary.user;
		}),
	]);

	if (seatedUsers.size > soldPlan.beneficiaries_max) {
		throw new InvalidPayloadError({
			reason: `Plan ${JSON.stringify(soldPlan.code)} allows`
				+ ` ${JSON.stringify(soldPlan.beneficiaries_max)} beneficiaries,`
				+ ` subscriptions ${JSON.stringify(creditedIds)} seat`
				+ ` ${JSON.stringify(seatedUsers.size)}`,
		});
	}
}

export async function readSoldPlan(trx: Knex, planCode: unknown): Promise<SoldPlan> {
	const soldPlan: SoldPlan | undefined = typeof planCode === 'string'
		? await selectSoldPlan(trx, planCode)
		: undefined;

	if (soldPlan === undefined) {
		throw new InvalidPayloadError({
			reason: `Plan ${JSON.stringify(planCode ?? null)} does not exist`,
		});
	}

	if (soldPlan.status === 'archived') {
		throw new InvalidPayloadError({
			reason: `Plan ${JSON.stringify(soldPlan.code)} is archived,`
				+ ' it sells no more',
		});
	}

	if (soldPlan.status !== 'active') {
		throw new InvalidPayloadError({
			reason: `Plan ${JSON.stringify(soldPlan.code)} is`
				+ ` ${JSON.stringify(soldPlan.status)}, it sells no more`,
		});
	}

	return soldPlan;
}

// A decimal column: Postgres hands back "9.90", SQLite 9.9.
/** The checkout and its preview read `custom_amount` alike. */
export function readCustomAmount(customAmount: unknown): string | null {
	if (customAmount === undefined || customAmount === null) {
		return null;
	}

	if (typeof customAmount !== 'string' || !CHECKOUT_AMOUNT.test(customAmount)) {
		throw new InvalidPayloadError({
			reason: '"custom_amount" must be an amount like "14.90",'
				+ ` got ${JSON.stringify(customAmount)}`,
		});
	}

	return customAmount;
}

/** The plan's price, or the custom amount paid above it. */
export function readSoldCents(
	planAmount: number | string,
	customAmount: string | null,
): number {
	const planCents = readAmountCents(planAmount);

	const soldCents = customAmount === null
		? planCents
		: readAmountCents(customAmount);

	if (soldCents < planCents) {
		throw new InvalidPayloadError({
			reason: `"custom_amount" must be at least`
				+ ` ${JSON.stringify(formatAmountCents(planCents))},`
				+ ` got ${JSON.stringify(customAmount)}`,
		});
	}

	return soldCents;
}

export function readAmountCents(decimalAmount: number | string): number {
	return Math.round(Number(decimalAmount) * 100);
}

function formatAmountCents(amountCents: number): string {
	return (amountCents / 100).toFixed(2);
}

export function selectSoldPlan(trx: Knex, planCode: string) {
	const soldQuery = trx('subscription_plans')
		.select(
			'id',
			'code',
			'name',
			'status',
			'amount',
			'currency',
			'interval',
			'beneficiaries_max',
		)
		.where('code', planCode)
		.first();

	// A plan joining a group waits for this checkout's row, then copies the
	// group onto it (copyJoinedExclusiveGroup).
	// TODO(#610): no lock on the other dialects.
	if (trx.client.dialect === 'postgresql') {
		soldQuery.forShare();
	}

	return soldQuery;
}
