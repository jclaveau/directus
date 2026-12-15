import type { Knex } from 'knex';
import {
	convertCreditCents,
	type ExchangeRate,
} from './ecb-exchange-rates.js';
import {
	isEcbRateDayStale,
	readEcbRatesOfRow,
	readNewestEcbRates,
	type StoredEcbRates,
} from './stored-exchange-rates.js';

export type CreditTimeUnit = 'second' | 'minute' | 'hour' | 'day';

export const CREDIT_TIME_UNITS: CreditTimeUnit[] = [
	'second',
	'minute',
	'hour',
	'day',
];

const CREDIT_TIME_UNIT_MS: Record<CreditTimeUnit, number> = {
	second: 1_000,
	minute: 60_000,
	hour: 3_600_000,
	day: 86_400_000,
};

/**
 * What one ending subscription of the payer still owes them: `sourceCents` in
 * its own plan's currency, `creditCents` in the sold plan's, at the ECB's
 * `exchangeRate` when the two differ, read from the day of the stored rate
 * `exchangeRateId` of the sold currency.
 */
export type CreditShare = {
	subscriptionId: number;
	planName: string;
	creditCents: number;
	sourceCents: number;
	sourceCurrency: string;
	exchangeRate: ExchangeRate | null;
	exchangeRateId: number | null;
	unusedUnits: number;
	periodUnits: number;
};

/** An ending subscription's unused time the sold currency cannot take. */
export type UncreditedShare = {
	subscriptionId: number;
	planName: string;
	refusalReason: string;
};

export type ResubscribeCredit = {
	creditCents: number;
	creditShares: CreditShare[];
	uncreditedShares: UncreditedShare[];
};

/**
 * What each ending subscription's provider refunded of its period's paid
 * invoices.
 */
export type CreditRefunds = Map<number, { refundedCents: number }>;

export type CreditedRow = {
	id: number;
	plan_name: string;
	plan_currency: string;
	current_period_start: Date | number | string;
	current_period_end: Date | number | string;
};

/**
 * A plan sold for 0.00 takes no credit, which stays for a later paid checkout:
 * no period of it can be paid by credit.
 */
export async function readSoldCredit(
	database: Knex,
	soldQuery: Parameters<typeof readResubscribeCredit>[1] & {
		soldCents: number;
	},
): Promise<ResubscribeCredit> {
	const { soldCents, ...creditQuery } = soldQuery;

	if (soldCents === 0) {
		return { creditCents: 0, creditShares: [], uncreditedShares: [] };
	}

	return await readResubscribeCredit(database, creditQuery);
}

/**
 * The unused time the payer already paid for, on their subscriptions that end
 * at their period end, in the sold plan's currency: each one's paid invoices
 * and the credits it received in its period, times the share of its
 * `creditTimeUnit`s left, less the
 * credit it already gave: a unit counts as used once whole. A subscription
 * that still renews gives none: it is not ended behind its payer's back. One
 * paid in another currency is converted at the
 * newest stored ECB rates, refused once older than `EXCHANGE_RATE_DAYS_FRESH`
 * days, or at the day of `checkoutExchangeRateId`, the rate a checkout stored:
 * null when it converted none. A share it cannot convert gives no credit and
 * says why.
 */
export async function readResubscribeCredit(
	database: Knex,
	creditQuery: {
		creditTimeUnit: CreditTimeUnit;
		payerId: string;
		currency: string;
		creditedAt: Date;
		checkoutExchangeRateId?: number | null;
		creditRefunds?: CreditRefunds;
		/** A checkout's: two would each credit the same unused time. */
		lockCreditedRows?: boolean;
	},
): Promise<ResubscribeCredit> {
	const {
		creditTimeUnit,
		payerId,
		currency,
		creditedAt,
		checkoutExchangeRateId,
		creditRefunds,
		lockCreditedRows,
	} = creditQuery;

	const soldCurrency = currency.toUpperCase();

	const creditedRows = await selectCreditedRows(database, {
		payerId,
		creditedAt,
		lockCreditedRows,
	});

	const creditShares: CreditShare[] = [];
	const uncreditedShares: UncreditedShare[] = [];
	let ecbRatesRead: Promise<StoredEcbRates | null> | undefined;

	for (const creditedRow of creditedRows) {
		const rowRefund = creditRefunds?.get(creditedRow.id);

		const { sourceCents, unusedUnits, periodUnits } = await readRowCredit(
			database,
			creditedRow,
			{
				creditedAt,
				creditTimeUnit,
				refundedCents: rowRefund?.refundedCents ?? 0,
			},
		);

		const sourceCurrency = creditedRow.plan_currency.toUpperCase();

		if (sourceCents <= 0) {
			continue;
		}

		if (sourceCurrency === soldCurrency) {
			creditShares.push({
				subscriptionId: creditedRow.id,
				planName: creditedRow.plan_name,
				creditCents: sourceCents,
				sourceCents,
				sourceCurrency,
				exchangeRate: null,
				exchangeRateId: null,
				unusedUnits,
				periodUnits,
			});

			continue;
		}

		ecbRatesRead ??= readCreditEcbRates(database, checkoutExchangeRateId);

		const ecbRates = await ecbRatesRead;

		try {
			refuseUnusableEcbRates({
				ecbRates,
				checkoutExchangeRateId,
				foreignCurrency: sourceCurrency === 'EUR'
					? soldCurrency
					: sourceCurrency,
				creditedAt,
			});

			const { convertedCents, exchangeRate } = convertCreditCents({
				sourceCents,
				sourceCurrency,
				soldCurrency,
				ecbRates: ecbRates!,
			});

			// Less than a cent once converted, like a same-currency share of none.
			if (convertedCents <= 0) {
				continue;
			}

			creditShares.push({
				subscriptionId: creditedRow.id,
				planName: creditedRow.plan_name,
				creditCents: convertedCents,
				sourceCents,
				sourceCurrency,
				exchangeRate,
				exchangeRateId: ecbRates!.rateIds[soldCurrency]!,
				unusedUnits,
				periodUnits,
			});
		}
		catch (convertError) {
			uncreditedShares.push({
				subscriptionId: creditedRow.id,
				planName: creditedRow.plan_name,
				refusalReason: (convertError as Error).message,
			});
		}
	}

	return {
		creditCents: creditShares.reduce((creditSum, creditShare) => {
			return creditSum + creditShare.creditCents;
		}, 0),
		creditShares,
		uncreditedShares,
	};
}

/**
 * The payer's subscriptions that end at their period end, still running at
 * `creditedAt`: the ones whose unused time a checkout credits. Locked on
 * postgres for `lockCreditedRows`, so a second checkout waits for the first's
 * credit rows.
 */
export function selectCreditedRows(
	database: Knex,
	{ payerId, creditedAt, lockCreditedRows }: {
		payerId: string;
		creditedAt: Date;
		lockCreditedRows?: boolean | undefined;
	},
): Knex.QueryBuilder<CreditedRow, CreditedRow[]> {
	const creditedQuery = database('subscriptions')
		.join('subscription_plans', 'subscription_plans.id', 'subscriptions.plan')
		.select(
			'subscriptions.id',
			'subscription_plans.name as plan_name',
			'subscription_plans.currency as plan_currency',
			'subscriptions.current_period_start',
			'subscriptions.current_period_end',
		)
		.where('subscriptions.payer', payerId)
		.whereNotNull('subscriptions.provider_subscription_id')
		.whereNotNull('subscriptions.current_period_start')
		.where('subscriptions.current_period_end', '>', creditedAt)
		.where((endingQuery) => {
			endingQuery.where('subscriptions.status', 'canceled')
				.orWhere('subscriptions.cancel_at_period_end', true);
		})
		// A resumed row's time lives on in the row resuming it: credited once.
		.whereNotExists((resumingQuery) => {
			resumingQuery.select('resuming.id')
				.from('subscriptions as resuming')
				.whereRaw('?? = ??', ['resuming.continues', 'subscriptions.id']);
		})
		.orderBy('subscriptions.id');

	// TODO(#610): sqlite serialises its writers; mariadb and cockroach take no
	// lock here, so two checkouts may credit the same unused time.
	if (lockCreditedRows === true && database.client.dialect === 'postgresql') {
		creditedQuery.forUpdate('subscriptions');
	}

	return creditedQuery as Knex.QueryBuilder<CreditedRow, CreditedRow[]>;
}

function readCreditEcbRates(
	database: Knex,
	checkoutExchangeRateId: number | null | undefined,
): Promise<StoredEcbRates | null> {
	if (checkoutExchangeRateId === undefined) {
		return readNewestEcbRates(database);
	}

	if (checkoutExchangeRateId === null) {
		return Promise.resolve(null);
	}

	return readEcbRatesOfRow(database, checkoutExchangeRateId);
}

// The day a checkout stored converts whatever its age: the payer was shown it.
function refuseUnusableEcbRates({
	ecbRates,
	checkoutExchangeRateId,
	foreignCurrency,
	creditedAt,
}: {
	ecbRates: StoredEcbRates | null;
	checkoutExchangeRateId: number | null | undefined;
	foreignCurrency: string;
	creditedAt: Date;
}): void {
	if (checkoutExchangeRateId === null) {
		throw new Error('The checkout converted no other currency');
	}

	if (ecbRates === null) {
		throw new Error('No ECB exchange rate is stored yet');
	}

	if (
		checkoutExchangeRateId === undefined
		&& isEcbRateDayStale(ecbRates.rateDate, creditedAt)
	) {
		throw new Error(`The newest ${JSON.stringify(foreignCurrency)} rate is from`
			+ ` ${JSON.stringify(ecbRates.rateDate)}`);
	}
}

async function readRowCredit(
	database: Knex,
	creditedRow: CreditedRow,
	{ creditedAt, creditTimeUnit, refundedCents }: {
		creditedAt: Date;
		creditTimeUnit: CreditTimeUnit;
		refundedCents: number;
	},
): Promise<{ sourceCents: number; unusedUnits: number; periodUnits: number }> {
	const periodStart = new Date(creditedRow.current_period_start).getTime();
	const periodEnd = new Date(creditedRow.current_period_end).getTime();

	if (periodEnd <= periodStart) {
		return { sourceCents: 0, unusedUnits: 0, periodUnits: 0 };
	}

	const paidInvoices: { amount: number | string }[] = await database(
		'subscription_invoices',
	)
		.select('amount')
		.where({ subscription: creditedRow.id, status: 'paid' })
		.whereBetween('date_issued', [
			new Date(periodStart),
			new Date(periodEnd),
		]);

	// A credit it received paid for its period like money did.
	const receivedCredits: { amount: number | string }[] = await database(
		'subscription_credits',
	)
		.select('amount')
		.where('subscription', creditedRow.id)
		.whereBetween('date_applied', [
			new Date(periodStart),
			new Date(periodEnd),
		]);

	const appliedEvents: { amount: number | string | null }[] = await database(
		'subscription_events',
	)
		.select('amount')
		.where({ subscription: creditedRow.id, source: 'credit_applied' });

	const paidCents = sumAmountCents(paidInvoices)
		+ sumAmountCents(receivedCredits)
		- refundedCents;

	const appliedCents = sumAmountCents(appliedEvents);
	const unitMs = CREDIT_TIME_UNIT_MS[creditTimeUnit];
	// A period ending inside a unit counts that unit whole.
	const periodUnits = Math.ceil((periodEnd - periodStart) / unitMs);

	const usedUnits = Math.max(
		0,
		Math.floor((creditedAt.getTime() - periodStart) / unitMs),
	);

	const unusedUnits = periodUnits - usedUnits;

	return {
		sourceCents: Math.max(
			0,
			Math.floor(paidCents * unusedUnits / periodUnits) - appliedCents,
		),
		unusedUnits,
		periodUnits,
	};
}

// A decimal column: Postgres hands back "9.90", SQLite 9.9.
function sumAmountCents(amountRows: { amount: number | string | null }[]) {
	return amountRows.reduce((centSum, amountRow) => {
		return centSum + Math.round(Number(amountRow.amount ?? 0) * 100);
	}, 0);
}

/**
 * The first payment once the credit is taken off: a credit worth whole periods
 * pushes the first charge past them, the rest comes off the first payment,
 * which Mollie needs above zero to set up the mandate.
 */
export function splitCheckoutCredit(
	creditTerms: { soldCents: number; creditCents: number },
): { coveredPeriods: number; firstPaymentCents: number } {
	const { soldCents, creditCents } = creditTerms;
	const coveredPeriods = Math.floor(creditCents / soldCents);

	return {
		coveredPeriods,
		firstPaymentCents: soldCents - (creditCents - coveredPeriods * soldCents),
	};
}
