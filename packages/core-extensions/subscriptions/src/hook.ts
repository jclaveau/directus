import { defineHook } from '@directus/extensions-sdk/scalabus';
import type {
	CreateEntries,
	EventContext,
	ExtensionAccessCheck,
	PrimaryKey,
	UpdateEntries,
} from '@directus/types';
import {
	readCreditTimeUnit,
	readReconcileCron,
	readSubscriptionsConfig,
} from './config/read-subscriptions-config.js';
import { fetchEcbRatesXml } from './members/ecb-exchange-rates.js';
import {
	listResumedChainSeatKeys,
	revokeDeletedBeneficiaryAccesses,
} from './members/revoke-deleted-beneficiary-accesses.js';
import {
	refuseBeneficiaryMove,
	refuseCreditWrite,
	refuseExchangeRateWrite,
	refuseFrozenPlanUpdate,
	refuseLastManagerDelete,
	refuseLastManagerMove,
	refusePlanDelete,
	refusePlanStatusUpdate,
	refuseSubscriptionEventWrite,
	refuseSubscriptionInvoiceWrite,
	refuseSubscriptionStateUpdate,
} from './plans/refuse-direct-writes.js';
import {
	copyJoinedExclusiveGroup,
	fillExclusiveGroupCopy,
} from './plans/exclusive-group-copy.js';
import { syncExchangeRates } from './members/stored-exchange-rates.js';
import { refuseResumedSeatDelete } from './members/subscription-chain.js';
import { createProviders } from './providers/create-providers.js';
import type { SubscriptionProviders } from './providers/types.js';
import { enqueueReconcile } from './sync/enqueue-reconcile.js';
import { runSyncBatch } from './sync/run-sync-batch.js';
import {
	mountRawBody,
	readMaxPayloadSize,
} from './webhook/mount-raw-body.js';

export const SYNC_BATCH_CRON = '*/10 * * * * *';

/** The ECB publishes once a weekday around 16:00 CET: an hour late at most. */
export const EXCHANGE_RATES_CRON = '0 0 * * * *';

/**
 * A new install converts no credit until the first hourly run otherwise. A
 * schedule, not a boot hook: it waits for the migration and only one worker
 * runs each tick. Off the hour, beside the hourly sync.
 */
export const EMPTY_EXCHANGE_RATES_CRON = '30 * * * * *';

type WriteFilterContext = Pick<
	EventContext,
	'accountability' | 'database' | 'schema'
>;

export const subscriptionsHook = defineHook(
	'subscriptions-sync',
	({ filter, init, schedule }, {
		env,
		database,
		services,
		getSchema,
		logger,
		validateAccess,
		emitter,
	}) => {
		let enabledProviders: SubscriptionProviders | undefined;

		// Read at first use: the CLI loads this hook too, before
		// `subscriptions mollie-setup-webhook` has made the webhook secret a
		// Mollie key requires. The server refuses that env at boot already.
		const readEnabledProviders = (): SubscriptionProviders => {
			enabledProviders ??= createProviders(readSubscriptionsConfig(env));

			return enabledProviders;
		};

		const maxPayloadSize = readMaxPayloadSize(env);
		const reconcileCron = readReconcileCron(env);
		const creditTimeUnit = readCreditTimeUnit(env);

		init('middlewares.before', ({ app }) => {
			mountRawBody(app, maxPayloadSize);
		});

		// A filter runs before the write's own access check: without this, a caller
		// the write answers 403 would read the refusal, and which plan it names.
		async function validateWriteAccess(
			accessCheck: Omit<ExtensionAccessCheck, 'accountability'>,
			{ accountability, database: filterDatabase, schema }: WriteFilterContext,
		) {
			// No accountability: a service called without any, which checks nothing.
			if (accountability === null) {
				return;
			}

			await validateAccess(
				{ ...accessCheck, accountability },
				{ knex: filterDatabase, schema: schema! },
			);
		}

		async function validateUpdateAccess(
			collection: string,
			updateEntries: UpdateEntries,
			filterContext: WriteFilterContext,
		) {
			for (const updateEntry of updateEntries) {
				if ('data' in updateEntry) {
					await validateWriteAccess(
						{
							action: 'update',
							collection,
							primaryKeys: updateEntry.keys,
							fields: Object.keys(updateEntry.data),
						},
						filterContext,
					);
				}
			}
		}

		function refuseRecordWriteAs(
			recordCollection: string,
			action: ExtensionAccessCheck['action'],
			refuseRecordWrite: () => never,
		) {
			return async (
				_eventPayload: unknown,
				_eventMeta: unknown,
				filterContext: WriteFilterContext,
			): Promise<never> => {
				await validateWriteAccess(
					{ action, collection: recordCollection },
					filterContext,
				);

				return refuseRecordWrite();
			};
		}

		filter<PrimaryKey[]>(
			'subscription_plans.items.delete',
			async (planKeys, _eventMeta, filterContext) => {
				await validateWriteAccess(
					{
						action: 'delete',
						collection: 'subscription_plans',
						primaryKeys: planKeys,
					},
					filterContext,
				);

				return await refusePlanDelete(planKeys, filterContext.database);
			},
		);

		filter<UpdateEntries>(
			'subscription_plans.items.update',
			async (updateEntries, _eventMeta, filterContext) => {
				await validateUpdateAccess(
					'subscription_plans',
					updateEntries,
					filterContext,
				);

				await refusePlanStatusUpdate(updateEntries, filterContext.database);
				await refuseFrozenPlanUpdate(updateEntries, filterContext.database);

				// Services, not knex: pg's refusal reaches the caller translated.
				return await copyJoinedExclusiveGroup(
					updateEntries,
					filterContext.database,
					async (itemCollection, itemKeys, itemData) => {
						return await new services.ItemsService(itemCollection, {
							knex: filterContext.database,
							schema: filterContext.schema!,
						})
							.updateMany(itemKeys, itemData, { emitEvents: false });
					},
				);
			},
		);

		filter<PrimaryKey[]>(
			'subscription_managers.items.delete',
			async (managerKeys, _eventMeta, filterContext) => {
				await validateWriteAccess(
					{
						action: 'delete',
						collection: 'subscription_managers',
						primaryKeys: managerKeys,
					},
					filterContext,
				);

				return await refuseLastManagerDelete(
					managerKeys,
					filterContext.database,
				);
			},
		);

		filter<UpdateEntries>(
			'subscription_managers.items.update',
			async (updateEntries, _eventMeta, filterContext) => {
				await validateUpdateAccess(
					'subscription_managers',
					updateEntries,
					filterContext,
				);

				return await refuseLastManagerMove(
					updateEntries,
					filterContext.database,
				);
			},
		);

		filter<UpdateEntries>(
			'subscriptions.items.update',
			async (updateEntries, _eventMeta, filterContext) => {
				await validateUpdateAccess(
					'subscriptions',
					updateEntries,
					filterContext,
				);

				return refuseSubscriptionStateUpdate(updateEntries);
			},
		);

		filter(
			'subscription_events.items.create',
			refuseRecordWriteAs(
				'subscription_events',
				'create',
				refuseSubscriptionEventWrite,
			),
		);

		filter(
			'subscription_events.items.update',
			refuseRecordWriteAs(
				'subscription_events',
				'update',
				refuseSubscriptionEventWrite,
			),
		);

		filter(
			'subscription_events.items.delete',
			refuseRecordWriteAs(
				'subscription_events',
				'delete',
				refuseSubscriptionEventWrite,
			),
		);

		// Before the rows go, in the delete's transaction: a beneficiary removed by
		// a request would otherwise keep the policy it no longer pays for.
		filter<PrimaryKey[]>(
			'subscription_beneficiaries.items.delete',
			async (beneficiaryKeys, _eventMeta, filterContext) => {
				await validateWriteAccess(
					{
						action: 'delete',
						collection: 'subscription_beneficiaries',
						primaryKeys: beneficiaryKeys,
					},
					filterContext,
				);

				// A sync or the chain's own cascade deletes with no request.
				if (filterContext.accountability !== null) {
					await refuseResumedSeatDelete(
						filterContext.database,
						beneficiaryKeys,
					);
				}

				const chainSeatKeys = await listResumedChainSeatKeys(
					filterContext.database,
					beneficiaryKeys,
				);

				await revokeDeletedBeneficiaryAccesses({
					trx: filterContext.database,
					accessService: new services.AccessService({
						knex: filterContext.database,
						schema: filterContext.schema!,
					}),
					beneficiaryKeys: [...beneficiaryKeys, ...chainSeatKeys],
				});

				if (chainSeatKeys.length > 0) {
					await new services.ItemsService('subscription_beneficiaries', {
						knex: filterContext.database,
						schema: filterContext.schema!,
					})
						.deleteMany(chainSeatKeys, { emitEvents: false });
				}

				return beneficiaryKeys;
			},
		);

		filter<UpdateEntries>(
			'subscription_beneficiaries.items.update',
			async (updateEntries, _eventMeta, filterContext) => {
				await validateUpdateAccess(
					'subscription_beneficiaries',
					updateEntries,
					filterContext,
				);

				return await refuseBeneficiaryMove(
					updateEntries,
					filterContext.database,
				);
			},
		);

		filter(
			'subscription_invoices.items.create',
			refuseRecordWriteAs(
				'subscription_invoices',
				'create',
				refuseSubscriptionInvoiceWrite,
			),
		);

		filter(
			'subscription_invoices.items.update',
			refuseRecordWriteAs(
				'subscription_invoices',
				'update',
				refuseSubscriptionInvoiceWrite,
			),
		);

		filter(
			'subscription_invoices.items.delete',
			refuseRecordWriteAs(
				'subscription_invoices',
				'delete',
				refuseSubscriptionInvoiceWrite,
			),
		);

		filter(
			'subscription_exchange_rates.items.update',
			refuseRecordWriteAs(
				'subscription_exchange_rates',
				'update',
				refuseExchangeRateWrite,
			),
		);

		filter(
			'subscription_credits.items.update',
			refuseRecordWriteAs(
				'subscription_credits',
				'update',
				refuseCreditWrite,
			),
		);

		filter(
			'subscription_exchange_rates.items.delete',
			refuseRecordWriteAs(
				'subscription_exchange_rates',
				'delete',
				refuseExchangeRateWrite,
			),
		);

		filter(
			'subscription_credits.items.delete',
			refuseRecordWriteAs(
				'subscription_credits',
				'delete',
				refuseCreditWrite,
			),
		);

		filter<CreateEntries>(
			'subscriptions.items.create',
			async (createEntries, _eventMeta, filterContext) => {
				await validateWriteAccess(
					{ action: 'create', collection: 'subscriptions' },
					filterContext,
				);

				return await fillExclusiveGroupCopy(
					createEntries,
					filterContext.database,
				);
			},
		);

		schedule(SYNC_BATCH_CRON, async () => {
			const schemaOverview = await getSchema();

			await runSyncBatch({
				creditTimeUnit,
				database,
				enabledProviders: readEnabledProviders(),
				logger,
				createAccessService: (trx) => {
					return new services.AccessService({
						knex: trx,
						schema: schemaOverview,
					});
				},
				// The extensions' own emitter, not the global one `action()` listens
				// on: a listener registers `emitter.onAction('subscriptions.synced')`.
				// A listener throwing synchronously rejects emitAction itself.
				emitSyncedAction: (syncedAction) => {
					emitter
						.emitAction('subscriptions.synced', syncedAction, {
							database,
							schema: schemaOverview,
							accountability: null,
						})
						.catch((listenerError: unknown) => {
							const listenerMessage = listenerError instanceof Error
								? listenerError.message
								: listenerError;

							logger.warn(
								'A "subscriptions.synced" listener threw:'
								+ ` ${JSON.stringify(listenerMessage)}`,
							);
						});
				},
			});
		});

		schedule(reconcileCron, async () => {
			await enqueueReconcile(database, readEnabledProviders());
		});

		schedule(EXCHANGE_RATES_CRON, async () => {
			await syncExchangeRates({
				database,
				fetchRatesXml: fetchEcbRatesXml,
				syncedAt: new Date(),
				logger,
			});
		});

		schedule(EMPTY_EXCHANGE_RATES_CRON, async () => {
			await syncExchangeRatesWhileEmpty();
		});

		async function syncExchangeRatesWhileEmpty(): Promise<void> {
			const anyStoredRate = await database('subscription_exchange_rates')
				.select('id')
				.first();

			if (anyStoredRate === undefined) {
				await syncExchangeRates({
					database,
					fetchRatesXml: fetchEcbRatesXml,
					syncedAt: new Date(),
					logger,
				});
			}
		}
	},
);
