import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import type { Knex } from 'knex';
import type {
	CheckoutStart,
	SubscriptionProvider,
	SubscriptionProviders,
} from '../providers/types.js';
import { readPlanInterval } from '../sync/sync-subscription.js';
import { addBeneficiary } from './add-beneficiary.js';
import { addManager } from './add-manager.js';
import { createPendingSubscription } from './create-pending-subscription.js';
import {
	type CreditTimeUnit,
	readResubscribeCredit,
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
	reusedRowId: number | null;
	creditedIds: number[];
};

const CHECKOUT_AMOUNT = /^\d+\.\d{2}$/;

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

	const checkoutStart = await database.transaction(async (trx) => {
		return await storePendingCheckout(trx, {
			userId,
			creditTimeUnit,
			checkoutPayload,
		});
	});

	const checkoutPage = await subscriptionProvider.createCheckout(checkoutStart);

	// The confirm and the reconcile find the payment among this customer's, and
	// a second checkout of the credit sees this one reached its provider.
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
	} = payloadFields;

	const providerNames = [...enabledProviders.keys()].sort();

	if (typeof providerName !== 'string'
		|| !providerNames.includes(providerName)) {
		throw new InvalidPayloadError({
			reason: `"provider" must be one of ${JSON.stringify(providerNames)},`
				+ ` got ${JSON.stringify(providerName ?? null)}`,
		});
	}

	const checkedAmount = readCustomAmount(customAmount);

	if (!isAllowedRedirect(redirectUrl, checkoutUrlAllowList)) {
		throw new InvalidPayloadError({
			reason: `URL ${JSON.stringify(redirectUrl ?? null)} can't be used to`
				+ ' return from a checkout',
		});
	}

	return {
		planCode,
		providerName,
		customAmount: checkedAmount,
		redirectUrl,
	};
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
 * A payer checking out the same plan again, with the same provider, reuses the
 * pending row no payment bound yet, so abandoned pages leave one row behind.
 */
async function storePendingCheckout(
	trx: Knex,
	{ userId, creditTimeUnit, checkoutPayload }: {
		userId: string;
		creditTimeUnit: CreditTimeUnit;
		checkoutPayload: CheckoutPayload;
	},
): Promise<CheckoutStart> {
	const { planCode, providerName, customAmount, redirectUrl } = checkoutPayload;
	const soldPlan = await readSoldPlan(trx, planCode);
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
	const { creditCents, creditShares } = await readResubscribeCredit(trx, {
		creditTimeUnit,
		payerId: userId,
		currency: soldPlan.currency,
		creditedAt: new Date(),
	});

	const checkoutCredit = creditCents === 0
		? null
		: formatAmountCents(creditCents);

	// Its activation converts at this rate's day, however old by then.
	const checkoutExchangeRateId = creditShares.find((creditShare) => {
		return creditShare.exchangeRateId !== null;
	})?.exchangeRateId ?? null;

	const pendingRow = await trx('subscriptions')
		.select('id')
		.where({
			payer: userId,
			plan: soldPlan.id,
			provider: providerName,
			status: 'pending',
		})
		.whereNull('provider_subscription_id')
		.first();

	const checkoutCreditTake: CheckoutCreditTake = {
		payerId: userId,
		reusedRowId: pendingRow?.id ?? null,
		creditedIds: creditShares
			.filter((creditShare) => {
				return creditShare.creditCents > 0;
			})
			.map((creditShare) => {
				return creditShare.subscriptionId;
			}),
	};

	if (checkoutCreditTake.creditedIds.length > 0) {
		await refuseTakenCredit(trx, checkoutCreditTake);
		await refuseUnseatedBeneficiaries(trx, soldPlan, checkoutCreditTake);
	}

	let directusSubscription: number;

	if (pendingRow === undefined) {
		directusSubscription = await createPendingSubscription(trx, {
			plan: soldPlan.id,
			provider: providerName,
			checkoutColumns: {
				payer: userId,
				custom_amount: storedAmount,
				checkout_credit: checkoutCredit,
				checkout_exchange_rate: checkoutExchangeRateId,
			},
		});

		await addManager(trx, { subscription: directusSubscription, user: userId });

		await addBeneficiary(trx, {
			subscription: directusSubscription,
			user: userId,
		});
	}
	else {
		directusSubscription = pendingRow.id;

		await trx('subscriptions')
			.where('id', directusSubscription)
			.update({
				custom_amount: storedAmount,
				checkout_credit: checkoutCredit,
				checkout_exchange_rate: checkoutExchangeRateId,
				date_updated: new Date(),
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
 * Two open checkouts would each promise the same unused time: the second
 * waits until the first is paid, or expired. One whose provider call failed
 * holds no provider customer: it never reached a payment page, so takes none.
 */
async function refuseTakenCredit(
	trx: Knex,
	{ payerId, reusedRowId, creditedIds }: CheckoutCreditTake,
): Promise<void> {
	const takingCheckout = await trx('subscriptions')
		.select('id')
		.where({ payer: payerId, status: 'pending' })
		.whereNull('provider_subscription_id')
		.whereNotNull('provider_customer_id')
		.whereNotNull('checkout_credit')
		.whereNotIn(
			'id',
			reusedRowId === null
				? []
				: [reusedRowId],
		)
		.orderBy('id')
		.first();

	if (takingCheckout !== undefined) {
		throw new InvalidPayloadError({
			reason: `Checkout ${JSON.stringify(takingCheckout.id)} already takes`
				+ ` the credit of subscription ${JSON.stringify(creditedIds[0])}`,
		});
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
		? await trx('subscription_plans')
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
			.first()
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
