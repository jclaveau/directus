import { defineMigration } from '@directus/extensions-sdk/scalabus';

export const addCreditExchangeRateColumns = defineMigration(
	'20261205A-add-credit-exchange-rate-columns',
	{
		async up(knex) {
			await knex.schema.alterTable('subscription_events', (table) => {
				// A `credit_applied` event from another currency: the ECB rate its
				// amount was converted at, and the day the ECB published it.
				table.decimal('exchange_rate', 18, 8)
					.nullable();

				table.date('exchange_rate_date')
					.nullable();
			});
		},

		async down(knex) {
			await knex.schema.alterTable('subscription_events', (table) => {
				table.dropColumn('exchange_rate');
				table.dropColumn('exchange_rate_date');
			});
		},
	},
);
