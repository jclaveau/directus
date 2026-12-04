import type { Knex } from 'knex';

export type SubscriptionEventSource =
	| 'sync'
	| 'user'
	| 'provider_missing'
	| 'user_deleted'
	| 'plan_archived'
	| 'webhook_unreadable'
	| 'credit_applied';

export type SubscriptionEvent = {
	subscriptionId: number;
	status: string;
	currentPeriodStart?: Date | number | string | null;
	currentPeriodEnd: Date | number | string | null;
	cancelAtPeriodEnd: boolean;
	/** A `credit_applied` event's share of the credit, as "4.95". */
	amount?: string;
	/** A `credit_applied` event's ECB rate, from its currency to the sold one. */
	exchangeRate?: number;
	/** The day the ECB published `exchangeRate`, as "2026-12-04". */
	exchangeRateDate?: string;
	source: SubscriptionEventSource;
	userId: string | null;
	recordedAt: Date;
};

/** The history a dispute reads: `subscriptions` holds the last state only. */
export async function recordSubscriptionEvent(
	trx: Knex,
	subscriptionEvent: SubscriptionEvent,
): Promise<void> {
	await trx('subscription_events').insert({
		subscription: subscriptionEvent.subscriptionId,
		status: subscriptionEvent.status,
		current_period_end: subscriptionEvent.currentPeriodEnd,
		cancel_at_period_end: subscriptionEvent.cancelAtPeriodEnd,
		source: subscriptionEvent.source,
		user: subscriptionEvent.userId,
		date_created: subscriptionEvent.recordedAt,
		// Written only when given: a write that knows no period start leaves it.
		...subscriptionEvent.currentPeriodStart === undefined
			? {}
			: { current_period_start: subscriptionEvent.currentPeriodStart },
		...subscriptionEvent.amount === undefined
			? {}
			: { amount: subscriptionEvent.amount },
		...subscriptionEvent.exchangeRate === undefined
			? {}
			: {
				exchange_rate: subscriptionEvent.exchangeRate,
				exchange_rate_date: subscriptionEvent.exchangeRateDate,
			},
	});
}

/** A signed webhook nobody could read, kept so it can be read and replayed. */
export async function recordUnreadableWebhook(
	database: Knex,
	unreadableWebhook: { rawBody: Buffer; receivedAt: Date },
): Promise<void> {
	await database('subscription_events').insert({
		subscription: null,
		status: null,
		current_period_end: null,
		cancel_at_period_end: null,
		source: 'webhook_unreadable',
		user: null,
		date_created: unreadableWebhook.receivedAt,
		payload: unreadableWebhook.rawBody.toString('utf8'),
	});
}
