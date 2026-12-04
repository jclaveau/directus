import { defineMigration } from '@directus/extensions-sdk/scalabus';

export const addCreditColumns = defineMigration(
	'20261204A-add-credit-columns',
	{
		async up(knex) {
			await knex.schema.alterTable('subscriptions', (table) => {
				// Null until a sync reads it: such a row credits nothing.
				table.timestamp('current_period_start', { useTz: true })
					.nullable();

				// What the checkout took off the first payment, null without one.
				table.decimal('checkout_credit', 10, 2)
					.nullable();
			});

			await knex.schema.alterTable('subscription_events', (table) => {
				table.timestamp('current_period_start', { useTz: true })
					.nullable();

				// A `credit_applied` event's share of the credit, else null.
				table.decimal('amount', 10, 2)
					.nullable();
			});
		},

		async down(knex) {
			await knex.schema.alterTable('subscription_events', (table) => {
				table.dropColumn('current_period_start');
				table.dropColumn('amount');
			});

			await knex.schema.alterTable('subscriptions', (table) => {
				table.dropColumn('current_period_start');
				table.dropColumn('checkout_credit');
			});
		},
	},
);
