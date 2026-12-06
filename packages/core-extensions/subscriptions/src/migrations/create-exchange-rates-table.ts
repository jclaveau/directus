import { defineMigration } from '@directus/extensions-sdk/scalabus';

export const createExchangeRatesTable = defineMigration(
	'20261205A-create-exchange-rates-table',
	{
		async up(knex) {
			// What 1 EUR buys in each currency on an ECB rate day, EUR included,
			// copied by the hourly sync: a credit converts at these rows only.
			await knex.schema.createTable('subscription_exchange_rates', (table) => {
				table.increments('id');

				table.date('rate_date')
					.notNullable();

				table.string('currency', 3)
					.notNullable();

				table.decimal('rate', 18, 8)
					.notNullable();

				table.unique(['rate_date', 'currency']);
			});

			await knex('directus_collections').insert({
				collection: 'subscription_exchange_rates',
				icon: 'currency_exchange',
				hidden: false,
				sort: 7,
				group: 'subscriptions',
			});

			// The rate of the sold currency a credit converted at, its day's rows
			// giving the other side: the sweep keeps a day one of them points at.
			await knex.schema.alterTable('subscription_events', (table) => {
				table.integer('exchange_rate')
					.unsigned()
					.nullable()
					.references('id')
					.inTable('subscription_exchange_rates')
					.onDelete('RESTRICT');

				table.index(['exchange_rate']);
			});

			await knex.schema.alterTable('subscriptions', (table) => {
				table.integer('checkout_exchange_rate')
					.unsigned()
					.nullable()
					.references('id')
					.inTable('subscription_exchange_rates')
					.onDelete('RESTRICT');

				table.index(['checkout_exchange_rate']);
			});
		},

		async down(knex) {
			await knex.schema.alterTable('subscriptions', (table) => {
				table.dropIndex(['checkout_exchange_rate']);
				table.dropForeign(['checkout_exchange_rate']);
				table.dropColumn('checkout_exchange_rate');
			});

			await knex.schema.alterTable('subscription_events', (table) => {
				table.dropIndex(['exchange_rate']);
				table.dropForeign(['exchange_rate']);
				table.dropColumn('exchange_rate');
			});

			await knex('directus_collections')
				.where('collection', 'subscription_exchange_rates')
				.delete();

			await knex.schema.dropTable('subscription_exchange_rates');
		},
	},
);
