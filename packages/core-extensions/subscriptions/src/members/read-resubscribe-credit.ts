import type { Knex } from 'knex';

/** What one ending subscription of the payer still owes them. */
export type CreditShare = {
	subscriptionId: number;
	planName: string;
	creditCents: number;
};

export type ResubscribeCredit = {
	creditCents: number;
	creditShares: CreditShare[];
};

type CreditedRow = {
	id: number;
	plan_name: string;
	current_period_start: Date | number | string;
	current_period_end: Date | number | string;
};

/**
 * The unused time the payer already paid for, on their subscriptions that end
 * at their period end, in the sold plan's currency: each one's paid invoices
 * of its period, times the share of the period left, less the credit it
 * already gave. A subscription that still renews gives none: it is not ended
 * behind its payer's back.
 */
export async function readResubscribeCredit(
	database: Knex,
	creditQuery: { payerId: string; currency: string; creditedAt: Date },
): Promise<ResubscribeCredit> {
	const { payerId, currency, creditedAt } = creditQuery;

	const creditedRows: CreditedRow[] = await database('subscriptions')
		.join('subscription_plans', 'subscription_plans.id', 'subscriptions.plan')
		.select(
			'subscriptions.id',
			'subscription_plans.name as plan_name',
			'subscriptions.current_period_start',
			'subscriptions.current_period_end',
		)
		.where('subscriptions.payer', payerId)
		.whereRaw('upper(subscription_plans.currency) = ?', [
			currency.toUpperCase(),
		])
		.whereNotNull('subscriptions.provider_subscription_id')
		.whereNotNull('subscriptions.current_period_start')
		.where('subscriptions.current_period_end', '>', creditedAt)
		.where((endingQuery) => {
			endingQuery.where('subscriptions.status', 'canceled')
				.orWhere('subscriptions.cancel_at_period_end', true);
		})
		.orderBy('subscriptions.id');

	const creditShares: CreditShare[] = [];

	for (const creditedRow of creditedRows) {
		const creditCents = await readRowCredit(database, creditedRow, creditedAt);

		if (creditCents > 0) {
			creditShares.push({
				subscriptionId: creditedRow.id,
				planName: creditedRow.plan_name,
				creditCents,
			});
		}
	}

	return {
		creditCents: creditShares.reduce((creditSum, creditShare) => {
			return creditSum + creditShare.creditCents;
		}, 0),
		creditShares,
	};
}

async function readRowCredit(
	database: Knex,
	creditedRow: CreditedRow,
	creditedAt: Date,
): Promise<number> {
	const periodStart = new Date(creditedRow.current_period_start).getTime();
	const periodEnd = new Date(creditedRow.current_period_end).getTime();

	if (periodEnd <= periodStart) {
		return 0;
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

	const appliedEvents: { amount: number | string | null }[] = await database(
		'subscription_events',
	)
		.select('amount')
		.where({ subscription: creditedRow.id, source: 'credit_applied' });

	const paidCents = sumAmountCents(paidInvoices);
	const appliedCents = sumAmountCents(appliedEvents);
	const leftShare = (periodEnd - creditedAt.getTime()) / (periodEnd - periodStart);

	return Math.max(0, Math.floor(paidCents * leftShare) - appliedCents);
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
