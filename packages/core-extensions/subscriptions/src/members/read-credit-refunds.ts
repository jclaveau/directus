import type { Knex } from 'knex';
import type { SubscriptionProviders } from '../providers/types.js';
import {
	type CreditRefunds,
	selectCreditedRows,
} from './read-resubscribe-credit.js';

/**
 * Read before the checkout's transaction, one provider call per paid invoice
 * of each credited period: a refund made in the provider's dashboard comes off
 * the credit. A credit already applied stays applied. An invoice of a provider
 * no longer enabled counts as not refunded: refunds are rare and made by hand,
 * the warning names the subscription to check.
 */
export async function readCreditRefunds(
	database: Knex,
	{ enabledProviders, payerId, creditedAt, logger }: {
		enabledProviders: SubscriptionProviders;
		payerId: string;
		creditedAt: Date;
		logger: { warn: (message: string) => void };
	},
): Promise<CreditRefunds> {
	const creditRefunds: CreditRefunds = new Map();

	const creditedRows = await selectCreditedRows(database, {
		payerId,
		creditedAt,
	});

	for (const creditedRow of creditedRows) {
		const paidInvoices: {
			provider: string;
			provider_reference: string;
		}[] = await database('subscription_invoices')
			.select('provider', 'provider_reference')
			.where({ subscription: creditedRow.id, status: 'paid' })
			.whereBetween('date_issued', [
				new Date(creditedRow.current_period_start),
				new Date(creditedRow.current_period_end),
			])
			.orderBy('id');

		let refundedCents = 0;
		const disabledProviderNames = new Set<string>();

		for (const paidInvoice of paidInvoices) {
			const invoiceProvider = enabledProviders.get(paidInvoice.provider);

			if (invoiceProvider === undefined) {
				disabledProviderNames.add(paidInvoice.provider);

				continue;
			}

			refundedCents += await invoiceProvider.readRefundedCents(
				paidInvoice.provider_reference,
			);
		}

		for (const disabledProviderName of disabledProviderNames) {
			logger.warn(
				`The provider ${JSON.stringify(disabledProviderName)} is not enabled: the`
				+ ' paid invoices of subscription'
				+ ` ${JSON.stringify(creditedRow.id)} count as not refunded`,
			);
		}

		creditRefunds.set(creditedRow.id, { refundedCents });
	}

	return creditRefunds;
}
