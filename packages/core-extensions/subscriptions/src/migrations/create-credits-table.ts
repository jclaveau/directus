import { defineMigration } from '@directus/extensions-sdk/scalabus';

export const createCreditsTable = defineMigration(
	'20261205B-create-credits-table',
	{
		async up(knex) {
			// What a pending subscription takes off its first payment, one row per
			// ending subscription it credits; its first sync sets `date_applied`.
			await knex.schema.createTable('subscription_credits', (table) => {
				table.increments('id');

				table.integer('subscription')
					.unsigned()
					.notNullable()
					.references('id')
					.inTable('subscriptions')
					.onDelete('CASCADE');

				table.integer('credited_subscription')
					.unsigned()
					.notNullable()
					.references('id')
					.inTable('subscriptions')
					.onDelete('RESTRICT');

				// In the sold plan's currency.
				table.decimal('amount', 10, 2)
					.notNullable();

				// The stored ECB rate of the sold currency, null in one currency.
				table.integer('exchange_rate')
					.unsigned()
					.nullable()
					.references('id')
					.inTable('subscription_exchange_rates')
					.onDelete('RESTRICT');

				table.timestamp('date_applied', { useTz: true })
					.nullable();

				table.index(['subscription']);
				table.index(['exchange_rate']);

				// Two pending subscriptions never take one ending subscription's credit.
				// TODO(#610): MariaDB has no partial index, so it lets them both.
				if (knex.client.dialect !== 'mysql') {
					table.unique(['credited_subscription'], {
						indexName: 'subscription_credits_unapplied_unique',
						predicate: knex.whereNull('date_applied'),
					});
				}
			});

			await knex('directus_collections').insert({
				collection: 'subscription_credits',
				icon: 'redeem',
				hidden: false,
				sort: 8,
				group: 'subscriptions',
			});
		},

		async down(knex) {
			await knex('directus_collections')
				.where('collection', 'subscription_credits')
				.delete();

			await knex.schema.dropTable('subscription_credits');
		},
	},
);
