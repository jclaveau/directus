import type { Knex } from 'knex';
import type { SubscriptionProviders } from '../providers/types.js';
import {
	type CreditRefunds,
	selectCreditedRows,
} from './read-resubscribe-credit.js';

/**
 * Read before the checkout's transaction, one provider call per paid invoice
 * of each credited period: a refund made in the provider's dashboard comes off
 * the credit. A credit already applied stays applied.
 */
export async function readCreditRefunds(
	database: Knex,
	{ enabledProviders, payerId, creditedAt }: {
		enabledProviders: SubscriptionProviders;
		payerId: string;
		creditedAt: Date;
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

		for (const paidInvoice of paidInvoices) {
			const invoiceProvider = enabledProviders.get(paidInvoice.provider);

			if (invoiceProvider === undefined) {
				creditRefunds.set(creditedRow.id, {
					refusalReason: `The provider ${JSON.stringify(paidInvoice.provider)}`
						+ ' is not enabled: its refunds cannot be read',
				});

				break;
			}

			refundedCents += await invoiceProvider.readRefundedCents(
				paidInvoice.provider_reference,
			);
		}

		if (!creditRefunds.has(creditedRow.id)) {
			creditRefunds.set(creditedRow.id, { refundedCents });
		}
	}

	return creditRefunds;
}
