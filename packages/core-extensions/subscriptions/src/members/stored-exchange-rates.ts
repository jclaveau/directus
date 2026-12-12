import type { Knex } from 'knex';
import { type EcbRates, parseEcbRates } from './ecb-exchange-rates.js';

/** The ECB rates of one stored day, with each currency's row id. */
export type StoredEcbRates = EcbRates & { rateIds: Record<string, number> };

/**
 * A rate day older than this converts no credit, and the sweep may delete it.
 * The ECB skips weekends and holidays: 5 days at most without a new day, from
 * the Thursday before Easter to the Tuesday after it.
 */
export const EXCHANGE_RATE_DAYS_FRESH = 5;

const DAY_MILLISECONDS = 86_400_000;

type StoredRateRow = {
	id: number;
	currency: string;
	rate: number | string;
};

type RateDateRow = { rate_date: Date | string };

/**
 * Inserts the day's rates, EUR's 1 included; a stored day is never rewritten,
 * so a credit converted at it stays reproducible after an ECB correction.
 */
export async function storeEcbRates(
	database: Knex,
	ecbRates: EcbRates,
): Promise<number> {
	const rateRows = Object.entries(ecbRates.eurRates)
		.map(([rateCurrency, eurRate]) => {
			return {
				rate_date: ecbRates.rateDate,
				currency: rateCurrency,
				rate: eurRate,
			};
		});

	await database('subscription_exchange_rates')
		.insert(rateRows)
		.onConflict(['rate_date', 'currency'])
		.ignore();

	return rateRows.length;
}

/**
 * Deletes the rates older than `EXCHANGE_RATE_DAYS_FRESH` days that a newer
 * row of their currency replaced, unless an event or a credit points at a
 * row of their day: that day's rates are the other side of its conversion.
 */
export async function sweepExchangeRates(
	database: Knex,
	sweptAt: Date,
): Promise<number> {
	const freshSince = formatUtcDate(new Date(
		sweptAt.getTime() - EXCHANGE_RATE_DAYS_FRESH * DAY_MILLISECONDS,
	));

	// TODO(#610): MariaDB refuses a DELETE reading its own table in a subquery.
	return await database('subscription_exchange_rates')
		.where('rate_date', '<', freshSince)
		.whereExists((newerQuery) => {
			newerQuery.select('newer_rate.id')
				.from('subscription_exchange_rates as newer_rate')
				.whereRaw('?? = ??', [
					'newer_rate.currency',
					'subscription_exchange_rates.currency',
				])
				.whereRaw('?? > ??', [
					'newer_rate.rate_date',
					'subscription_exchange_rates.rate_date',
				]);
		})
		.whereNotExists((eventQuery) => {
			eventQuery.select('event_rate.id')
				.from('subscription_exchange_rates as event_rate')
				.join(
					'subscription_events',
					'subscription_events.exchange_rate',
					'event_rate.id',
				)
				.whereRaw('?? = ??', [
					'event_rate.rate_date',
					'subscription_exchange_rates.rate_date',
				]);
		})
		.whereNotExists((creditQuery) => {
			creditQuery.select('credit_rate.id')
				.from('subscription_exchange_rates as credit_rate')
				.join(
					'subscription_credits',
					'subscription_credits.exchange_rate',
					'credit_rate.id',
				)
				.whereRaw('?? = ??', [
					'credit_rate.rate_date',
					'subscription_exchange_rates.rate_date',
				]);
		})
		.delete();
}

/** The rates of the newest stored day, null while none is stored. */
export async function readNewestEcbRates(
	database: Knex,
): Promise<StoredEcbRates | null> {
	const newestRow: RateDateRow | undefined = await database(
		'subscription_exchange_rates',
	)
		.select('rate_date')
		.orderBy('rate_date', 'desc')
		.first();

	if (newestRow === undefined) {
		return null;
	}

	return await readRatesOfDay(database, newestRow.rate_date);
}

/** The rates of the day a checkout converted at, by the row it stored. */
export async function readEcbRatesOfRow(
	database: Knex,
	rateId: number,
): Promise<StoredEcbRates> {
	const storedRow: RateDateRow | undefined = await database(
		'subscription_exchange_rates',
	)
		.select('rate_date')
		.where('id', rateId)
		.first();

	if (storedRow === undefined) {
		throw new Error(`The exchange rate ${JSON.stringify(rateId)} does not exist`);
	}

	return await readRatesOfDay(database, storedRow.rate_date);
}

async function readRatesOfDay(
	database: Knex,
	rateDate: Date | string,
): Promise<StoredEcbRates> {
	const dayDate = formatRateDate(rateDate);

	const dayRows: StoredRateRow[] = await database('subscription_exchange_rates')
		.select('id', 'currency', 'rate')
		.where('rate_date', dayDate)
		.orderBy('currency');

	return {
		rateDate: dayDate,
		eurRates: Object.fromEntries(dayRows.map((dayRow) => {
			return [dayRow.currency, Number(dayRow.rate)];
		})),
		rateIds: Object.fromEntries(dayRows.map((dayRow) => {
			return [dayRow.currency, dayRow.id];
		})),
	};
}

/** Whether a day's rates are too old to convert a credit made at `readAt`. */
export function isEcbRateDayStale(rateDate: string, readAt: Date): boolean {
	const freshSince = formatUtcDate(new Date(
		readAt.getTime() - EXCHANGE_RATE_DAYS_FRESH * DAY_MILLISECONDS,
	));

	return rateDate < freshSince;
}

/**
 * The hourly run, and the boot's while no rate is stored: copies the ECB's day
 * then sweeps. Each failure is logged and tried again at the next run.
 */
export async function syncExchangeRates({
	database,
	fetchRatesXml,
	syncedAt,
	logger,
}: {
	database: Knex;
	fetchRatesXml: () => Promise<string>;
	syncedAt: Date;
	logger: { error: (message: string) => void };
}): Promise<void> {
	try {
		await storeEcbRates(database, parseEcbRates(await fetchRatesXml()));
	}
	catch (storeError) {
		logger.error(
			'The ECB exchange rates could not be stored, tried again next hour:'
			+ ` ${JSON.stringify((storeError as Error).message)}`,
		);
	}

	try {
		await sweepExchangeRates(database, syncedAt);
	}
	catch (sweepError) {
		logger.error(
			'The exchange rates sweep was refused, tried again next hour:'
			+ ` ${JSON.stringify((sweepError as Error).message)}`,
		);
	}
}

// node-postgres reads a `date` column as the local midnight of that day.
function formatRateDate(rateDate: Date | string): string {
	if (typeof rateDate === 'string') {
		return rateDate.slice(0, 10);
	}

	return [
		String(rateDate.getFullYear()),
		String(rateDate.getMonth() + 1)
			.padStart(2, '0'),
		String(rateDate.getDate())
			.padStart(2, '0'),
	].join('-');
}

function formatUtcDate(formattedAt: Date): string {
	return formattedAt.toISOString()
		.slice(0, 10);
}
