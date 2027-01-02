import { randomUUID } from 'node:crypto';
import { useEnv } from '@directus/env';
import { findContactEmail } from '@directus/utils';
import { parse as parseBytes } from 'bytes';
import type {
	CacheConfigEvent,
	CachePurgeMode,
	CacheTimeseries,
	CacheTimeseriesBucket,
	UserIdentity,
} from '@directus/types';
import type { Knex } from 'knex';
import type Keyv from 'keyv';
import { useBus } from './bus/index.js';
import { resolvedCacheTtl } from './cache-config.js';
import { cacheSetting } from './cache-settings.js';
import { cacheExpiresAtKey, cachePinsKey } from './cache-sidecars.js';
import { cacheStoreDropsEntries } from './cache-store-probe.js';
import getDatabase from './database/index.js';
import { useLogger } from './logger/index.js';
import { redisConfigAvailable, useRedis } from './redis/index.js';
import { CACHE_ENTRY_VERIFIED_AT } from './utils/cache-entry-verified-at.js';
import { getMilliseconds } from './utils/get-milliseconds.js';
import { storedScopedCachePin } from './utils/printable-scoped-cache-pins.js';
import { userName } from './utils/user-name.js';
import {
	EMAILS_COLLECTION,
	type StoredUserEmail,
} from './auth/utils/stored-user-emails.js';
import { IDENTITIES_COLLECTION } from './auth/utils/stored-user-identities.js';

// The timeseries wire types live in @directus/types so the app chart shares them.
// Re-exported for consumers; the import above is what binds them in this file.
export type {
	CacheConfigEvent,
	CachePurgeMode,
	CacheTimeseries,
	CacheTimeseriesBucket,
};

/**
 * Cache telemetry buffered in a Redis Stream and drained to three PG tables so a
 * hit/miss never touches the DB on the hot path:
 *
 *   - `directus_cache_stats_events` — lean fact, one row per hit/miss: cache key +
 *     age-at-hit (shorten signal), gap-since-expiry (lengthen signal, from a
 *     tombstone), effective TTL. Timescale hypertable + retention where present;
 *     a daily app-level reap (CACHE_STATS_RETENTION) bounds it on every dialect.
 *   - `directus_cache_stats_descriptors` — dimension, one row per key: the request
 *     descriptor (method/path/collection/user/query/size), upserted on fill.
 *   - `directus_cache_stats_anomalies` — silent not-cached / redis-error events.
 *   - `directus_cache_stats_purges` — one row per purge operation (not per evicted
 *     key), carrying how far it reached and how many entries it took.
 *
 * Eight stream kinds. Latency facts in `directus_cache_stats_events` (numeric
 * `kind`, all carrying duration_ms): `h` hit (0), `f` fill (2) a cached miss's
 * compute, `x`
 * anomaly-miss (3) a flagged-uncacheable miss, `o` other-miss (4) a silently-skipped
 * miss — the "Misses" curve pools 2/3/4. `m` miss (1, cache.ts) is the count only.
 * `d` descriptor + `a` anomaly + `p` purge demux to the other tables. Capture is
 * gated by a
 * runtime flag refreshed
 * from Redis, killable live by an admin or the size/buffer watchdog.
 */

export interface CacheHit {
	cacheKey: string;
	ageMs: number;
	ttlMs: number | null;
	durationMs: number | null;
}

export interface CacheMiss {
	cacheKey: string;
	gapMs: number | null;
	ttlMs: number | null;
}

/** One purge operation: how far it reached, and how much it took with it. */
export interface CachePurge {
	/**
	 * Correlates the operations of ONE purge. Omitted, each operation gets its own
	 * id — right when it is its own purge. Passed, several share it: a mutation
	 * whose scope was unresolvable runs the coarse collection fallback AND a second
	 * pass for the pins a hook declared, and an entry both reach must count one
	 * purge, not two.
	 */
	purgeId?: string | undefined;
	collection: string | null; // null on a namespace-wide clear
	mode: CachePurgeMode;
	// The scoped cache pins this purge actually dropped, in the display form
	// `collection[:field=value]`, so a purge joins against an entry's own pins.
	// Null where the list is derived rather than chosen (`collection`,
	// `namespace`) and `collection` plus `mode` already state the reach.
	scopedCachePins: string[] | null;
	scopedCachePinCount: number; // that reach as a number, for every mode
	evicted: number | null; // entries those sets held; null = whole-namespace clear
	// Wall-clock of the purge itself. It is awaited inside the mutation, so this
	// is time added to the write, not a background cost — and null where no write
	// waited on it (a retried purge), so the latency percentiles stay the write's.
	durationMs: number | null;
	// Which index scans the purge took and how much they read, so a slow purge
	// says whether it walked the whole collection. Null where it read no index —
	// a namespace clear, or a purge with nothing to scan for.
	scopedCacheScan?: CachePurgeScan | null;
}

/**
 * What a purge's index scans read. `scanArms` names the arms that ran, `+`-joined
 * in a fixed order (`row`, `row+declared`, `row+collection`, `collection`), so a
 * bucket groups on it as written.
 *
 * `scanMs` is the time spent waiting on the scans' pages, summed over the arms:
 * the row and declared arms run side by side, so it can exceed `durationMs`, and
 * it holds Redis queueing and event-loop stalls as much as Redis's own work.
 */
export interface CachePurgeScan {
	scanArms: string;
	scannedIndexKeys: number;
	scannedMembers: number;
	scanMs: number;
}

export interface CacheDescriptor {
	cacheKey: string; // stats identity (getCacheKey().hash) — always fixed-length
	redisKey: string; // the actual Redis key, for inspection + eviction
	coarse: boolean; // scoped collection pinned bare (no value slice) — over-purges
	method: string;
	path: string;
	collection: string | null;
	userId: string | null;
	// A GET's query string as sent; a GraphQL read's document and variables.
	query: string;
	bytes: number;
	fillMs: number;
	// The scoped cache pins this entry was filled under, in the display form the
	// purge side records — the join that answers "was this entry covered by that
	// purge?".
	scopedCachePins: string[];
	// null = an anomaly locator, never filled (bytes/fillMs 0). It stamps last_filled
	// NULL, which alone marks it: never clobbers a real fill, hidden from the listing.
	lastFilled?: Date | null;
}

// A silent cache anomaly (not cached, or a Redis error) surfaced on the dashboard
// rather than dropped. Coarse scope is a descriptor flag, not an anomaly.
//   - missing_scope: scoped mode, response has no scope pin (can't be purged).
//   - unautopurgeable_scope: a read hook scoped TO a pin no write auto-purges (a
//     value slice on a non-scoped field) without `manuallyPurged` — left uncached.
//   - unguarded_scope: a read hook scoped TO a collection whose purge counter the
//     read never captured, so an in-flight purge of it cannot be detected — left
//     uncached rather than stored with no way to notice it went stale.
//   - value_too_large: payload over CACHE_VALUE_MAX_SIZE.
//   - redis_error: a Redis write failed.
//   - stale_entry: the cache audit replayed the entry and the database answered
//     something else (cache-audit.ts).
//   - pin_drift: the audit's replay pinned other pins than the entry was filled
//     under — same body today, one write to the uncovered pin from stale.
export type CacheAnomalyReason =
	| 'missing_scope'
	| 'unautopurgeable_scope'
	| 'unguarded_scope'
	| 'value_too_large'
	// A purge landed between this read's query and its fill, so the rows it holds
	// are already superseded and its pins missed that purge's sweep.
	| 'inflight_purge'
	| 'redis_error'
	| 'stale_entry'
	| 'pin_drift';

export interface CacheAnomaly {
	cacheKey: string;
	reason: CacheAnomalyReason;
	detail?: string | null; // byte size / error message
}

// One grouped anomaly for the admin cache tree: a (cache_key, reason) pair joined to
// its descriptor for path/method/query, with an occurrence count.
export interface CacheAnomalyRecord {
	cacheKey: string;
	reason: CacheAnomalyReason;
	path: string;
	method: string;
	query: string;
	url: string;
	count: number;
	sample: string | null;
	lastSeen: number;
}

export interface CacheEntryRecord {
	/**
	 * Purges that covered this entry's pins in the window. Read beside `hits`:
	 * more purges than hits means the cache is filling this response more often
	 * than it serves it, which is negative work.
	 */
	purges: number;
	key: string; // stats identity (the hash)
	redisKey: string; // the actual Redis key, for inspect + evict
	coarse: boolean; // scoped collection pinned bare — over-purges (a tuning signal)
	method: string;
	path: string;
	collection: string | null;
	// `name` is what `userName` shows; `email` the account's contact address
	user: { id: string; email: string | null; name: string } | null;
	query: string;
	url: string;
	size: number;
	hits: number;
	misses: number;
	fills: number;
	fillMs: number | null;
	hitMs: number | null;
	ttlMs: number | null;
	recommendedTtlMs: number | null;
	createdAt: number;
	expiresAt: number | null;
	lastHitAt: number | null;
	/** When the audit last replayed it; null until it has. */
	auditedAt: number | null;
	/**
	 * When it was last known to answer what the database does: the audit, or
	 * the fill where that came later. The audit queue orders on this.
	 */
	verifiedAt: number;
}

// What a latency percentile is measured over, in the funnel order the cache page
// reads: every timed response, the compute a miss had to do, the flagged and the
// cached slices of that compute, then a serve straight from cache.
export const CACHE_LATENCY_METRICS = [
	'response',
	'miss',
	'anomaly',
	'fill',
	'hit',
] as const;

export type CacheLatencyMetric = typeof CACHE_LATENCY_METRICS[number];

export interface CacheLatencyPercentiles {
	p50: number | null;
	p95: number | null;
	p99: number | null;
}

// Response-latency percentiles for one tree node. `method`/`query` null marks the
// endpoint rollup row, computed over the path's whole event set rather than summed
// from its query rows — a percentile of percentiles is not a percentile.
export type CacheGroupLatencyRecord = {
	path: string;
	method: string | null;
	query: string | null;
} & Record<CacheLatencyMetric, CacheLatencyPercentiles>;

export interface CacheStatsState {
	configured: boolean;
	enabled: boolean;
	// Why the subsystem is over its byte budget and cannot evict its way back,
	// or null when it is inside it. Not a disabled state — capture runs either
	// way; the flag above is the only thing that says whether it is collecting.
	budgetAlert: string | null;
	bufferLength: number;
	// Hot-path events dropped when the buffer hit its cap mid-flush (slow Redis).
	// Lifetime counter — a non-zero value means telemetry went lossy.
	droppedEvents: number;
}

// The stream's own ring, and the same doctrine the byte budget follows: over the
// cap, the oldest entry goes, capture does not. CACHE_STATS_MAX_BUFFER used to
// name the length at which capture was auto-disabled instead — an off switch for
// a resource Redis was already trimming.
const DEFAULT_STREAM_CAP = 1_000_000;

// Stream kind → the fact table's integer `kind`: 0 hit, 1 miss, 2 fill (the compute
// latency of a filled miss). Descriptors ('d') / anomalies ('a') demux elsewhere.
const EVENT_KIND_CODE: Record<string, number> = { h: 0, m: 1, f: 2, x: 3, o: 4 };

const MISS_LATENCY_KIND: Record<'fill' | 'anomaly' | 'other', string> = {
	fill: 'f',
	anomaly: 'x',
	other: 'o',
};

// One shared consumer group across all nodes: XREADGROUP '>' hands each entry to
// a single consumer, so overlapping drains on other nodes take disjoint slices —
// the append-only tables can't double-insert. Consumer name = per-process PEL owner.
const STREAM_GROUP = 'drain';
const CONSUMER_NAME = randomUUID();

// A consumer that read a batch then died leaves it pending; reclaim + re-drive it
// once idle this long (at-least-once, like the pre-group insert→XDEL semantics).
const PENDING_RECLAIM_AFTER = getMilliseconds('60s', 60_000);

const FLUSH_BATCH = 500;
const DEFAULT_GAP_LOOKBACK = getMilliseconds('1h', 3_600_000);

// The admin listing groups recent activity; older keys are reaped, not shown.
const DEFAULT_CACHE_STATS_WINDOW = getMilliseconds('24h', 86_400_000);
const MIN_CACHE_STATS_WINDOW = getMilliseconds('1m', 60_000);
const CACHE_STATS_LISTING_LIMIT = 200;

// The entries listing aggregates every event in its window, so its default is
// far shorter than the shared one: the row count scales with traffic, and a day
// of a busy cache spills the aggregate to disk.
const DEFAULT_CACHE_ENTRIES_WINDOW = getMilliseconds('10m', 600_000);

// The latency listing scans that same event window through fifteen ordered-set
// aggregates, and returns a row per endpoint group rather than a capped listing,
// so it is the most expensive of the four cache reads and defaults shortest.
const DEFAULT_CACHE_LATENCIES_WINDOW = getMilliseconds('10m', 600_000);

// An entry pinned to a hot slice is covered by every mutation of it, so the
// purges since its fill are unbounded. The newest few answer "was this entry
// invalidated and kept anyway"; the rest are the same answer repeated.
const CACHE_ENTRY_PURGE_LIMIT = 50;

// What one dimension-reap pass reads, and how many passes a tick takes. The two
// dimensions have no time axis to drop by, so their disk is whatever their live
// row count peaks at — a short cadence over bounded slates keeps that peak near
// the working set instead of a day's accumulation of orphans.
const DIMENSION_REAP_BATCH = 5000;
const DIMENSION_REAP_PASSES = 4;

// The fact tables, oldest-first evictable because their rows sit in chunks that
// can be dropped whole. CACHE_STATS_MAX_BYTES is held by cutting these.
const CACHE_STATS_FACTS = [
	'directus_cache_stats_events',
	'directus_cache_stats_purges',
	'directus_cache_stats_scoped_purge_pins',
];

// Everything the subsystem writes, which is what the budget measures: the facts
// above plus the dimensions and the two markers, held by their reapers instead.
const CACHE_STATS_TABLES = [
	...CACHE_STATS_FACTS,
	'directus_cache_stats_descriptors',
	'directus_cache_stats_scoped_entry_pins',
	'directus_cache_stats_anomalies',
	'directus_cache_stats_config_events',
];

// Evict down to this share of the budget, not to the line itself: at the line a
// tick's own writes put it back over and the ring cuts a chunk every tick.
const CACHE_STATS_BUDGET_LOW_WATER = 0.9;

// Telemetry the ring will not eat however tight the budget: a burst that filled
// it within the hour must not answer by deleting the hour that explains it.
const CACHE_STATS_MIN_RETENTION = getMilliseconds('6h', 21_600_000);

// Chunks one tick may drop. A budget lowered far below what the tables hold
// walks down over several ticks rather than dropping a fortnight in one.
const CACHE_STATS_EVICTIONS_PER_TICK = 8;

// Fallback event-retention window if CACHE_STATS_RETENTION is unset/unparsable.
const DEFAULT_RETENTION = getMilliseconds('30d', 2_592_000_000);

// A hot uncached path emits an anomaly per request; throttle to one sample per
// reason+key per minute so anomalies can't crowd out hit/miss telemetry.
const ANOMALY_THROTTLE_MS = getMilliseconds('1m', 60_000);

// Refreshed from Redis so a live toggle/autokill flips capture without a
// restart. Seeded false; the schedule primes it before the first request.
let cacheStatsActiveFlag = false;

// Single-flight latch for the drain (see drainCacheEvents), held as the running
// drain itself so a stats read can wait for it instead of answering before it.
let cacheEventDrainInFlight: Promise<number> | null = null;

// A panel polls every second: at most one read-triggered drain per interval.
const DRAIN_BEFORE_READ_INTERVAL = getMilliseconds('5s', 5_000);
let drainBeforeReadStartedAt = 0;

function statsNamespace(): string {
	return `${useEnv()['CACHE_NAMESPACE']}:stats`;
}

const streamKey = () => `${statsNamespace()}:events`;
const flagKey = () => `${statsNamespace()}:enabled`;
const budgetAlertKey = () => `${statsNamespace()}:budget_alert`;
const tombstoneKey = (redisKey: string) => `${statsNamespace()}:tomb:${redisKey}`;
// No namespace: the stats tables a truncate empties are shared by every one.
const truncatedAtKey = () => 'stats:truncated_at';

const anomalyThrottleKey = (reason: string, cacheKey: string) =>
	`${statsNamespace()}:anom:${reason}:${cacheKey}`;

/**
 * Master switch: opt-in (CACHE_STATS_ENABLED, default off) AND Redis reachable
 * (buffer + flag live there). The runtime flag can only narrow this, never widen.
 */
export function cacheStatsConfigured(): boolean {
	return useEnv()['CACHE_STATS_ENABLED'] === true && redisConfigAvailable();
}

// Hot-path gate — a plain module read, no Redis round-trip per request.
export function cacheStatsActive(): boolean {
	return cacheStatsActiveFlag;
}

function gapLookbackMs(): number {
	const configured = useEnv()['CACHE_STATS_GAP_LOOKBACK'];
	return getMilliseconds(configured, DEFAULT_GAP_LOOKBACK);
}

function retentionMs(): number {
	return getMilliseconds(useEnv()['CACHE_STATS_RETENTION'], DEFAULT_RETENTION);
}

/**
 * Clamp a caller-requested listing window (how far back entries + anomalies are
 * shown) to [1m, retention]: the admin can't ask for less than a minute, nor for
 * data already reaped past the retention cutoff. Undefined falls back to 24h.
 */
export function clampCacheStatsWindow(requested: number | undefined): number {
	if (requested === undefined || !Number.isFinite(requested)) {
		return DEFAULT_CACHE_STATS_WINDOW;
	}

	// Keep the ceiling at/above the floor: a sub-1m retention would otherwise invert
	// the clamp and return a window below MIN.
	return Math.min(
		Math.max(requested, MIN_CACHE_STATS_WINDOW),
		Math.max(retentionMs(), MIN_CACHE_STATS_WINDOW),
	);
}

/**
 * Re-read the runtime override into the in-process flag. Called on a short
 * per-instance interval so a toggle/autokill anywhere propagates within a tick.
 */
export async function refreshCacheStatsFlag(): Promise<void> {
	if (!cacheStatsConfigured()) {
		cacheStatsActiveFlag = false;
		return;
	}

	const override = await useRedis().get(flagKey());

	cacheStatsActiveFlag = override === null
		? true
		: override === '1';
}

// Per-tick XADD batching: captures buffer here; one pipelined flush per event-loop
// tick collapses N round-trips into one. A crash loses ≤1 tick (telemetry is lossy).
const CACHE_EVENT_BUFFER_CAP = 1000;

let cacheEventBuffer: string[][] = [];
let cacheEventBufferFlushScheduled = false;
let cacheEventBufferFlushInProgress = false;
let cacheEventBufferDropped = 0;

// Buffer one entry's fields; flush now if full, else at the tick boundary.
function xadd(fields: Record<string, string>): void {
	// Full while a flush is in flight (slow Redis): drop rather than grow the heap
	// unbounded on the hot path. Lossy by design; the drop surfaces on the state.
	if (cacheEventBufferFlushInProgress
		&& cacheEventBuffer.length >= CACHE_EVENT_BUFFER_CAP) {
		cacheEventBufferDropped += 1;
		return;
	}

	const flat: string[] = [];

	for (const [field, value] of Object.entries(fields)) {
		flat.push(field, value);
	}

	cacheEventBuffer.push(flat);

	if (cacheEventBuffer.length >= CACHE_EVENT_BUFFER_CAP) {
		void flushCacheEventBuffer();
	}
	else if (!cacheEventBufferFlushScheduled) {
		cacheEventBufferFlushScheduled = true;
		setImmediate(() => void flushCacheEventBuffer());
	}
}

// Flush the buffered XADDs in one pipelined round-trip. Errors are swallowed + the
// buffer cleared either way, so a failing Redis can't wedge it (telemetry is lossy).
export async function flushCacheEventBuffer(): Promise<void> {
	// One pipeline in flight at a time: under a slow (not down) Redis, defer instead
	// of stacking concurrent exec()s + their batches on the heap. Backpressure.
	if (cacheEventBufferFlushInProgress) {
		return;
	}

	cacheEventBufferFlushScheduled = false;

	if (cacheEventBuffer.length === 0) {
		return;
	}

	cacheEventBufferFlushInProgress = true;
	const batch = cacheEventBuffer;
	cacheEventBuffer = [];

	const pipe = useRedis().pipeline();
	const cap = Number(useEnv()['CACHE_STATS_MAX_BUFFER']) || DEFAULT_STREAM_CAP;

	for (const flat of batch) {
		// MAXLEN ~ drops the oldest entry once the stream is over its cap.
		// .call() over xadd() (spread trips its overloads).
		pipe.call(
			'XADD',
			streamKey(),
			'MAXLEN',
			'~',
			String(cap),
			'*',
			...flat,
		);
	}

	try {
		await pipe.exec();
	}
	catch (err: any) {
		useLogger().warn(err, `[cache-stats] XADD flush failed. ${err.message}`);
	}
	finally {
		cacheEventBufferFlushInProgress = false;

		// Anything buffered while the pipeline was in flight → chain a follow-up flush.
		if (cacheEventBuffer.length > 0) {
			setImmediate(() => void flushCacheEventBuffer());
		}
	}
}

export async function queueCacheHit(hit: CacheHit): Promise<void> {
	if (!cacheStatsActiveFlag) {
		return;
	}

	xadd({
		kind: 'h',
		cacheKey: hit.cacheKey,
		ageMs: String(hit.ageMs),
		ttlMs: hit.ttlMs === null
			? ''
			: String(hit.ttlMs),
		durationMs: hit.durationMs === null
			? ''
			: String(hit.durationMs),
		ts: String(Date.now()),
	});
}

// The compute latency of one miss, tagged by disposition so the latency chart can
// slice the umbrella "Misses" curve: `fill` cached (kind f/2), `anomaly` flagged
// uncacheable (x/3), `other` silently skipped (o/4). duration_ms carries the time;
// none use kind `m`, so the miss count stays untouched.
export function queueMissLatency(
	durationMs: number,
	disposition: 'fill' | 'anomaly' | 'other',
	cacheKey = '',
): void {
	if (!cacheStatsActiveFlag) {
		return;
	}

	xadd({
		kind: MISS_LATENCY_KIND[disposition],
		cacheKey,
		durationMs: String(durationMs),
		ts: String(Date.now()),
	});
}

export async function queueCacheMiss(miss: CacheMiss): Promise<void> {
	if (!cacheStatsActiveFlag) {
		return;
	}

	xadd({
		kind: 'm',
		cacheKey: miss.cacheKey,
		gapMs: miss.gapMs === null
			? ''
			: String(miss.gapMs),
		ttlMs: miss.ttlMs === null
			? ''
			: String(miss.ttlMs),
		ts: String(Date.now()),
	});
}

// Claim the once-per-window anomaly slot for a reason+key (SET NX): true for the
// first caller in the window, false when the slot is already taken.
export async function claimCacheAnomalyThrottleSlot(
	reason: CacheAnomalyReason,
	cacheKey: string,
): Promise<boolean> {
	if (!cacheStatsActiveFlag) {
		return false;
	}

	const claimed = await useRedis().set(
		anomalyThrottleKey(reason, cacheKey),
		'1',
		'PX',
		ANOMALY_THROTTLE_MS,
		'NX',
	);

	return claimed !== null;
}

// Emit an anomaly sample keyed by the request's cache key (the descriptor ref).
// Caller must have claimed the throttle slot first.
export function queueCacheAnomaly(entry: CacheAnomaly): void {
	if (!cacheStatsActiveFlag) {
		return;
	}

	xadd({
		kind: 'a',
		cacheKey: entry.cacheKey,
		reason: entry.reason,
		detail: entry.detail ?? '',
		ts: String(Date.now()),
	});
}

/**
 * Emit one purge operation — not one event per evicted key, which would put the
 * write path's fan-out onto the stream. A purge fires once per mutation, so this
 * is mutation-rate, and each row carries how far it reached and what it took.
 */
export function queueCachePurge(entry: CachePurge): void {
	// Gated on being CONFIGURED, not on the capture flag — deliberately unlike
	// the hit/miss emitters beside it. `recordCacheConfigEvent` records a flush
	// even while stats are off so it still shows once they return, and a purge is
	// the same class of event. The watchdog that kills capture kills it for
	// hit/miss volume; a purge is mutation-rate and is not what it defends
	// against, so losing purges to it would blind the page exactly when an
	// operator is looking for what evicted the cache.
	if (!cacheStatsConfigured()) {
		return;
	}

	xadd({
		kind: 'p',
		collection: entry.collection ?? '',
		mode: entry.mode,
		// One id per purge, so an entry covered by two of its pins counts it once —
		// and, where the caller supplies one, an entry covered by two operations of
		// the same purge counts it once too.
		purgeId: entry.purgeId ?? randomUUID(),
		scopedCachePins: JSON.stringify(entry.scopedCachePins ?? []),
		scopedCachePinCount: String(entry.scopedCachePinCount),
		// Empty = unknown, which is not the same as none. Only a namespace clear
		// sends it: it has no member list to count.
		evicted: entry.evicted === null
			? ''
			: String(entry.evicted),
		// Empty = no write waited on it, which the reader keeps out of the
		// percentiles (a retried purge).
		durationMs: entry.durationMs === null
			? ''
			: String(entry.durationMs),
		// Empty = no index was read, which the reader stores as unknown.
		scanArms: entry.scopedCacheScan?.scanArms ?? '',
		scannedIndexKeys: streamCount(entry.scopedCacheScan?.scannedIndexKeys),
		scannedMembers: streamCount(entry.scopedCacheScan?.scannedMembers),
		scanMs: streamCount(entry.scopedCacheScan?.scanMs),
		ts: String(Date.now()),
	});
}

function streamCount(count: number | undefined): string {
	return count === undefined
		? ''
		: String(Math.round(count));
}

// The per-key descriptor, emitted on a fill where every field is populated.
export async function queueCacheDescriptor(entry: CacheDescriptor): Promise<void> {
	if (!cacheStatsActiveFlag) {
		return;
	}

	xadd({
		kind: 'd',
		cacheKey: entry.cacheKey,
		redisKey: entry.redisKey,
		coarse: entry.coarse
			? '1'
			: '0',
		method: entry.method,
		path: entry.path,
		collection: entry.collection ?? '',
		userId: entry.userId ?? '',
		query: entry.query,
		bytes: String(entry.bytes),
		fillMs: String(entry.fillMs),
		scopedCachePins: JSON.stringify(entry.scopedCachePins),
		// Empty ts = no fill time = a locator; the drain reads last_filled off it.
		ts: entry.lastFilled === null
			? ''
			: String(Date.now()),
	});
}

/**
 * Drop a tombstone that outlives the cached entry: a re-request arriving after
 * the value expired can still read `expiredAt` and see how far past it came.
 *
 * TTL = the entry's remaining life + the gap lookback, so the tombstone lives
 * until `expiry + lookback`. Keying only off the lookback (measured from fill)
 * would kill it before a long-TTL entry even expires — losing the lengthen
 * signal for exactly the entries the recommendation targets.
 */
export async function writeCacheTombstone(
	redisKey: string,
	expiredAt: number,
): Promise<void> {
	if (!cacheStatsActiveFlag) {
		return;
	}

	const remainingLifeMs = Math.max(expiredAt - Date.now(), 0);

	await useRedis().set(
		tombstoneKey(redisKey),
		String(expiredAt),
		'PX',
		// Floor at 1ms: an already-expired entry with a zero lookback would otherwise
		// pass PX 0, which Redis rejects — dropping the gap (lengthen) signal.
		Math.max(remainingLifeMs + gapLookbackMs(), 1),
	);
}

// Gap since the entry expired, or null for a cold miss (no tombstone).
export async function readCacheMissGap(
	redisKey: string,
	now: number,
): Promise<number | null> {
	const stored = await useRedis().get(tombstoneKey(redisKey));

	if (stored === null) {
		return null;
	}

	return Math.max(now - Number(stored), 0);
}

// The expiry timestamp a live tombstone holds (when the key last expired), or
// null if none — for the admin drawer's per-key inspection.
export async function readCacheTombstone(
	redisKey: string,
): Promise<number | null> {
	if (!redisConfigAvailable()) {
		return null;
	}

	const stored = await useRedis().get(tombstoneKey(redisKey));

	return stored === null
		? null
		: Number(stored);
}

interface CacheEventRow {
	time: Date;
	cache_key: string;
	kind: number;
	age_ms: number | null;
	gap_ms: number | null;
	ttl_ms: number | null;
	duration_ms: number | null;
}

interface CacheDescriptorRow {
	cache_key: string;
	redis_key: string;
	coarse: boolean;
	method: string;
	path: string;
	collection: string | null;
	user_id: string | null;
	query: string;
	bytes: number;
	fill_ms: number;
	last_filled: Date | null; // null = anomaly locator, never filled
	// Written null on every fill: a refill puts the entry back where the audit
	// found it gone (see `retireCacheAuditQueue`).
	gone_at: null;
}

interface CacheAnomalyRow {
	time: Date;
	cache_key: string;
	reason: string;
	detail: string;
}

interface CachePurgeRow {
	time: Date;
	purge_id: string;
	collection: string | null;
	mode: CachePurgeMode;
	scoped_cache_pin_count: number;
	evicted: number | null; // null = a namespace clear, whose size is unknowable
	duration_ms: number | null;
	// Null = no index read, or queued by a build before these columns.
	scan_arms: string | null;
	scanned_index_keys: number | null;
	scanned_members: number | null;
	scan_ms: number | null;
}

/**
 * The collection a display-form scoped cache pin belongs to: `articles`, or the
 * head of `articles:owner=7`. Taken off the pin rather than off the descriptor,
 * since one entry can read across collections and carry a pin from each.
 */
function collectionOfScopedCachePin(scopedCachePin: string): string {
	const slice = scopedCachePin.indexOf(':');

	return slice === -1
		? scopedCachePin
		: scopedCachePin.slice(0, slice);
}

function parseFields(flat: string[]): Record<string, string> {
	const fields: Record<string, string> = {};

	for (let i = 0; i < flat.length; i += 2) {
		fields[flat[i]!] = flat[i + 1]!;
	}

	return fields;
}

function num(value: string | undefined): number | null {
	return value === undefined || value === ''
		? null
		: Number(value);
}

// Real queries waiting on a pool connection = the DB is the bottleneck. The
// flush draws from the same shared pool, so when callers are queued it backs off
// and leaves the batch buffered in the Redis stream (MAXLEN absorbs it) rather
// than stealing a connection from a live request. Not the event-loop pressure
// limiter (@directus/pressure) — that's the wrong signal for pool draw.
function dbPoolSaturated(db: Knex): boolean {
	const pool = db.client.pool;
	return (pool?.numPendingAcquires?.() ?? 0) > 0;
}

/**
 * Guarded entrypoint for the drain. A process-local latch makes an overlapping
 * tick on the same node a no-op; cross-node overlap is safe because the drain
 * reads through a shared consumer group (each entry to one consumer), not XRANGE.
 */
export async function drainCacheEvents(): Promise<number> {
	if (!cacheStatsConfigured() || cacheEventDrainInFlight) {
		return 0;
	}

	cacheEventDrainInFlight = drainCacheEventStream();

	try {
		return await cacheEventDrainInFlight;
	}
	finally {
		cacheEventDrainInFlight = null;
	}
}

/**
 * Drain before a stats read, so the read sees events up to the request however
 * slow CACHE_STATS_DRAIN_SCHEDULE is — a sleeping environment drains every 20m,
 * which left a 10m window empty. A drain already running is waited for, not
 * skipped. A failed drain never fails the read: it answers what is persisted.
 */
export async function drainCacheEventsBeforeRead(): Promise<void> {
	if (!cacheStatsConfigured()) {
		return;
	}

	try {
		if (cacheEventDrainInFlight) {
			await cacheEventDrainInFlight;
			return;
		}

		if (Date.now() - drainBeforeReadStartedAt < DRAIN_BEFORE_READ_INTERVAL) {
			return;
		}

		drainBeforeReadStartedAt = Date.now();
		await drainCacheEvents();
	}
	catch (err: any) {
		useLogger().warn(
			err,
			`[cache-stats] drain before read failed. ${err.message}`,
		);
	}
}

async function drainCacheEventStream(): Promise<number> {
	const db = getDatabase();

	// Yield entirely to live traffic when the pool is already contended.
	if (dbPoolSaturated(db)) {
		return 0;
	}

	const redis = useRedis();
	await ensureStreamGroup(redis);

	// Re-drive anything a crashed consumer left pending, then never-delivered ones.
	let drained = await reclaimStalePending(redis, db);

	for (;;) {
		if (dbPoolSaturated(db)) {
			break;
		}

		const truncatedAtRead = await readTruncatedAt(redis);

		// '>' = entries never handed to any consumer, so a concurrent drain on another
		// node gets a disjoint slice, never this same batch.
		const response = (await redis.call(
			'XREADGROUP',
			'GROUP',
			STREAM_GROUP,
			CONSUMER_NAME,
			'COUNT',
			String(FLUSH_BATCH),
			'STREAMS',
			streamKey(),
			'>',
		)) as [string, [string, string[]][]][] | null;

		const batch = response?.[0]?.[1] ?? [];

		if (batch.length === 0) {
			break;
		}

		await persistStreamBatch(redis, db, batch, truncatedAtRead);
		drained += batch.length;

		if (batch.length < FLUSH_BATCH) {
			break;
		}
	}

	return drained;
}

// Create the shared group idempotently before each drain. '0' + MKSTREAM so it
// also adopts entries already in the stream and survives a truncate that dropped
// it; BUSYGROUP just means another node (or an earlier tick) got there first.
async function ensureStreamGroup(redis: ReturnType<typeof useRedis>): Promise<void> {
	try {
		await redis.call('XGROUP', 'CREATE', streamKey(), STREAM_GROUP, '0', 'MKSTREAM');
	}
	catch (err: any) {
		if (!String(err?.message).includes('BUSYGROUP')) {
			throw err;
		}
	}
}

// Reclaim entries a dead consumer left pending past the idle window and re-drive
// them through the same persist path (at-least-once). XAUTOCLAIM transfers PEL
// ownership atomically, so two nodes reclaiming at once take disjoint slices.
async function reclaimStalePending(
	redis: ReturnType<typeof useRedis>,
	db: Knex,
): Promise<number> {
	let reclaimed = 0;
	let cursor = '0-0';

	for (;;) {
		if (dbPoolSaturated(db)) {
			break;
		}

		const truncatedAtRead = await readTruncatedAt(redis);

		const [nextCursor, batch] = (await redis.call(
			'XAUTOCLAIM',
			streamKey(),
			STREAM_GROUP,
			CONSUMER_NAME,
			String(PENDING_RECLAIM_AFTER),
			cursor,
			'COUNT',
			String(FLUSH_BATCH),
		)) as [string, [string, string[]][], string[]];

		if (batch.length > 0) {
			await persistStreamBatch(redis, db, batch, truncatedAtRead);
			reclaimed += batch.length;
		}

		// '0-0' = the scan wrapped back to the start; nothing left to reclaim.
		if (nextCursor === '0-0') {
			break;
		}

		cursor = nextCursor;
	}

	return reclaimed;
}

// Demux one stream batch into the three tables, then ack + delete its entries.
// Shared by the new-entry drain and the crashed-consumer reclaim.
/**
 * The pins a stream entry carries, `collection[:field=value]` each.
 *
 * JSON rather than a joined list: a pin holds a scope VALUE, and a value holding
 * a comma would otherwise arrive as two pins naming neither. An entry queued by
 * the build before this one is still in the stream while a deploy rolls, and
 * comes back under the key and the joining it was written with.
 */
function streamScopedCachePins(fields: Record<string, string>): string[] {
	const encoded = fields['scopedCachePins'];

	if (encoded === undefined || encoded === '') {
		return (fields['scopedCacheTags'] ?? '').split(',').filter(Boolean);
	}

	// A malformed field costs this entry's pins, never the batch: the drain that
	// threw here would stall every later event behind one unparseable purge.
	try {
		const parsed: unknown = JSON.parse(encoded);

		return Array.isArray(parsed)
			? parsed.filter((pin): pin is string => typeof pin === 'string')
			: [];
	}
	catch {
		return [];
	}
}

/** A stream count, or null where the producer sent none — never a made-up 0. */
function storedCount(streamed: string | undefined): number | null {
	return streamed
		? Number(streamed)
		: null;
}

// Read before a batch is, so a truncate landing after the read moves it
// whichever way the two interleave: the truncate drops the stream first.
// Event `ts` and this time come off each node's own clock: an event emitted
// within the skew between two nodes of a truncate may land on the wrong side.
async function readTruncatedAt(
	redis: ReturnType<typeof useRedis>,
): Promise<string> {
	return (await redis.get(truncatedAtKey())) ?? '0';
}

class TruncatedStreamBatchError extends Error {}

async function persistStreamBatch(
	redis: ReturnType<typeof useRedis>,
	db: Knex,
	batch: [string, string[]][],
	truncatedAtRead: string,
): Promise<void> {
	const ids = batch.map(([id]) => id);
	const events: CacheEventRow[] = [];
	const descriptors = new Map<string, CacheDescriptorRow>();
	const locators = new Map<string, CacheDescriptorRow>();
	const anomalies: CacheAnomalyRow[] = [];
	const purges: CachePurgeRow[] = [];

	const purgedScopedCachePins: {
		purge_id: string;
		time: Date;
		scoped_cache_pin: string;
		collection: string;
	}[] = [];

	// Keyed so the last fill in a batch wins, matching the descriptor upsert: an
	// entry's pins are replaced wholesale on refill, never merged with the old set.
	const entryScopedCachePins = new Map<string, {
		scoped_cache_pin: string;
		collection: string;
	}[]>();

	for (const [, flat] of batch) {
		const f = parseFields(flat);

		// Emitted before the last truncate, in this namespace or another: its
		// stream outlived the tables it was drained to. A locator has no ts.
		if (f['ts'] && Number(f['ts']) < Number(truncatedAtRead)) {
			continue;
		}

		const at = new Date(Number(f['ts']));

		if (f['kind'] === 'p') {
			purges.push({
				time: at,
				collection: f['collection']
					? f['collection']
					: null,
				purge_id: f['purgeId'] ?? '',
				mode: (f['mode'] ?? 'slices') as CachePurgeMode,
				// Under its old name when the build before this one queued it.
				scoped_cache_pin_count: Number(
					f['scopedCachePinCount'] ?? f['scopedCacheTagCount'] ?? 0,
				),
				// Empty came off a namespace clear: unknown, not none.
				evicted: f['evicted']
					? Number(f['evicted'])
					: null,
				// Absent = never measured; 0 would be an instant purge.
				duration_ms: storedCount(f['durationMs']),
				scan_arms: f['scanArms'] || null,
				scanned_index_keys: storedCount(f['scannedIndexKeys']),
				scanned_members: storedCount(f['scannedMembers']),
				scan_ms: storedCount(f['scanMs']),
			});

			// One row per pin the purge dropped, carrying the purge's own id so an
			// entry covered by two of them still counts the purge once.
			for (const scopedCachePin of streamScopedCachePins(f)) {
				purgedScopedCachePins.push({
					purge_id: f['purgeId'] ?? '',
					time: at,
					// Escaped on the way into the column, not at the producer, so any
					// caller queueing a purge is covered — a raw NUL fails the whole tick.
					scoped_cache_pin: storedScopedCachePin(scopedCachePin),
					collection: collectionOfScopedCachePin(scopedCachePin),
				});
			}

			// A collection-wide purge names no pin: it dropped the bare pin AND
			// every slice, and a pinned entry carries only its slice pin. Recording
			// the bare pin alone would attribute it to global reads and miss every
			// pinned entry, which is most of what it destroyed — so it is recorded
			// against the collection, in one row rather than one per derived slice.
			if (f['mode'] === 'collection' && f['collection']) {
				purgedScopedCachePins.push({
					purge_id: f['purgeId'] ?? '',
					time: at,
					scoped_cache_pin: '',
					collection: f['collection'],
				});
			}

			continue;
		}

		if (f['kind'] === 'a') {
			anomalies.push({
				time: at,
				cache_key: f['cacheKey']!,
				reason: f['reason'] ?? '',
				detail: f['detail'] ?? '',
			});

			continue;
		}

		if (f['kind'] === 'd') {
			const row: CacheDescriptorRow = {
				cache_key: f['cacheKey']!,
				redis_key: f['redisKey'] ?? '',
				coarse: f['coarse'] === '1',
				method: f['method'] ?? '',
				path: f['path'] ?? '',
				collection: f['collection']
					? f['collection']
					: null,
				user_id: f['userId']
					? f['userId']
					: null,
				query: f['query'] ?? '',
				bytes: Number(f['bytes'] ?? 0),
				fill_ms: Number(f['fillMs'] ?? 0),
				// Empty ts = never filled = a locator: NULL keeps Age honest + non-entry.
				last_filled: f['ts']
					? at
					: null,
				gone_at: null,
			};

			// Last write in the batch wins — a re-conflicting insert would throw.
			// Locators (last_filled null) insert-if-absent, never clobber a real fill.
			(row.last_filled === null
				? locators
				: descriptors).set(row.cache_key, row);

			// Only a real fill knows the pins; a locator is written at an anomaly
			// site where the read never got far enough to resolve them.
			if (row.last_filled !== null) {
				const filledUnder = [...new Set(streamScopedCachePins(f))];

				entryScopedCachePins.set(
					row.cache_key,
					filledUnder.map((scopedCachePin) => {
						return {
							// Same escaping as the purge side, or the two stop joining.
							scoped_cache_pin: storedScopedCachePin(scopedCachePin),
							collection: collectionOfScopedCachePin(scopedCachePin),
						};
					}),
				);
			}

			continue;
		}

		events.push({
			time: at,
			cache_key: f['cacheKey']!,
			kind: EVENT_KIND_CODE[f['kind']!] ?? 1,
			age_ms: num(f['ageMs']),
			gap_ms: num(f['gapMs']),
			ttl_ms: num(f['ttlMs']),
			duration_ms: num(f['durationMs']),
		});
	}

	try {
		// One transaction so a mid-batch failure rolls back atomically, never leaving
		// the fact events persisted while descriptors/anomalies are dropped.
		await db.transaction(async (trx) => {
			if (events.length > 0) {
				await trx.batchInsert('directus_cache_stats_events', events, FLUSH_BATCH);
			}

			if (descriptors.size > 0) {
				await trx('directus_cache_stats_descriptors')
					.insert([...descriptors.values()])
					.onConflict('cache_key')
					.merge();
			}

			// After real fills, so a locator only creates a row when none exists yet;
			// its zeros must never overwrite a cached entry's bytes/coarse/fill_ms.
			if (locators.size > 0) {
				await trx('directus_cache_stats_descriptors')
					.insert([...locators.values()])
					.onConflict('cache_key')
					.ignore();
			}

			if (anomalies.length > 0) {
				await trx.batchInsert(
					'directus_cache_stats_anomalies',
					anomalies,
					FLUSH_BATCH,
				);
			}

			if (purges.length > 0) {
				await trx.batchInsert('directus_cache_stats_purges', purges, FLUSH_BATCH);
			}

			if (purgedScopedCachePins.length > 0) {
				await trx.batchInsert(
					'directus_cache_stats_scoped_purge_pins',
					purgedScopedCachePins,
					FLUSH_BATCH,
				);
			}

			// Replaced, not merged: a refill under a narrower scope must not leave
			// the old pins behind claiming coverage the entry no longer has.
			if (entryScopedCachePins.size > 0) {
				await trx('directus_cache_stats_scoped_entry_pins')
					.whereIn('cache_key', [...entryScopedCachePins.keys()])
					.delete();

				const rows = [...entryScopedCachePins]
					.flatMap(([cacheKey, filledUnder]) => {
						return filledUnder.map((pinned) => {
							return { cache_key: cacheKey, ...pinned };
						});
					});

				if (rows.length > 0) {
					await trx.batchInsert(
						'directus_cache_stats_scoped_entry_pins',
						rows,
						FLUSH_BATCH,
					);
				}
			}

			// Last, once every table this batch writes is locked: a truncate since
			// the read emptied them, and committing would bring back what it cleared.
			// One that has not stamped its time yet waits on those locks to empty them.
			if (await readTruncatedAt(redis) !== truncatedAtRead) {
				throw new TruncatedStreamBatchError();
			}
		});
	}
	catch (err: any) {
		// Expected: the rollback is the point, nothing went wrong.
		if (err instanceof TruncatedStreamBatchError) {
			useLogger().info(
				`[cache-stats] dropped ${JSON.stringify(batch.length)} events `
				+ `read before a truncate`,
			);
		}
		// A batch that deterministically fails (bad row, constraint, dialect quirk)
		// must not wedge the drain: without the ack/del below it is redelivered every
		// tick forever. The transaction rolled back, so nothing landed — drop it to a
		// warning (telemetry is lossy by design).
		else {
			useLogger().warn(
				err,
				`[cache-stats] dropped ${JSON.stringify(batch.length)} unpersistable `
				+ `events. ${JSON.stringify(err.message)}`,
			);
		}
	}

	// Outside the try so a handled failure still clears the entries. XACK settles the
	// group's pending record; XDEL reclaims the stream memory.
	await redis.call('XACK', streamKey(), STREAM_GROUP, ...ids);
	await redis.call('XDEL', streamKey(), ...ids);
}

/** How far a purge reached, which decides what it can be matched against. */
const SCOPED_CACHE_PURGE_REACHES = ['pin', 'collection'] as const;

type ScopedCachePurgeReach = (typeof SCOPED_CACHE_PURGE_REACHES)[number];

/**
 * The join that answers "did this purge cover that entry", as a builder the
 * caller projects. One reach per call, because the two are asked in turn.
 *
 *  - `pin` — the purge named a pin the entry was filled under.
 *  - `collection` — the purge named no pin at all (the coarse fallback dropped
 *    the bare pin AND every slice, so no single pin states its reach), and a
 *    pinned entry carries only its slice pin, so the pin reach never sees it.
 *
 * Shared rather than written per caller because it is the join CONDITION the two
 * readers must agree on: a count saying an entry was purged, beside a listing
 * that cannot name the purge, would be reporting different things.
 */
function scopedCachePurgeCoverage(
	db: Knex,
	reach: ScopedCachePurgeReach,
	cacheKeys: string[],
	since: Date,
): Knex.QueryBuilder {
	if (reach === 'pin') {
		return db('directus_cache_stats_scoped_entry_pins as et')
			.join(
				'directus_cache_stats_scoped_purge_pins as pt',
				'pt.scoped_cache_pin',
				'et.scoped_cache_pin',
			)
			.where('pt.time', '>', since)
			.whereIn('et.cache_key', cacheKeys);
	}

	return db('directus_cache_stats_scoped_purge_pins as pt')
		.join(
			'directus_cache_stats_scoped_entry_pins as et',
			'et.collection',
			'pt.collection',
		)
		.where('pt.time', '>', since)
		.where('pt.scoped_cache_pin', '')
		.whereIn('et.cache_key', cacheKeys);
}

/** One purge that covered an entry, with the reach it was fired with. */
export interface CacheEntryPurgeRecord {
	time: number;
	mode: CachePurgeMode;
	collection: string | null;
	/** The pin both sides matched on, or null where the purge named none. */
	scopedCachePin: string | null;
	evicted: number | null;
}

/**
 * The purges that covered one entry since `since` — pass its `last_filled` and
 * the answer is what happened to it after it was written. Read beside `exists`:
 * a purge covering an entry that is still held is a missed invalidation, which
 * is the question the cached payload used to be eyeballed for.
 *
 * Ordered newest first and capped, because an entry pinned to a hot slice can
 * be covered by thousands of purges and the first few answer the question.
 */
export async function listPurgesCoveringEntry(
	cacheKey: string,
	since: Date,
): Promise<CacheEntryPurgeRecord[]> {
	if (!cacheStatsConfigured()) {
		return [];
	}

	const db = getDatabase();

	// The DB boundary: knex resolves a builder to `any`, so the row shape is
	// asserted here rather than at each field below.
	const rows: Record<string, unknown>[] = [];

	for (const reach of SCOPED_CACHE_PURGE_REACHES) {
		rows.push(...await scopedCachePurgeCoverage(db, reach, [cacheKey], since)
			.join('directus_cache_stats_purges as p', 'p.purge_id', 'pt.purge_id')
			.distinct(
				'p.purge_id',
				'p.time',
				'p.mode',
				'p.collection',
				'pt.scoped_cache_pin',
				'p.evicted',
			)
			// Ordered by pin as well so that where a purge covered several of the
			// entry's pins, which of them the deduplication below keeps is the same
			// answer on every read rather than whichever the DB happened to emit.
			.orderBy('p.time', 'desc')
			.orderBy('pt.scoped_cache_pin', 'asc')
			.limit(CACHE_ENTRY_PURGE_LIMIT) as Record<string, unknown>[]);
	}

	// A namespace clear names neither a pin nor a collection, so neither reach
	// above can join it — and it took every entry, this one included. Read
	// straight from the purges table, which is the only trace it leaves. Not
	// counted in the listing's `purges`: that column attributes a purge to the
	// scope it named, and a clear named none.
	rows.push(...await db('directus_cache_stats_purges as p')
		.where('p.mode', 'namespace')
		.where('p.time', '>', since)
		.select('p.purge_id', 'p.time', 'p.mode', 'p.collection', 'p.evicted')
		.orderBy('p.time', 'desc')
		.limit(CACHE_ENTRY_PURGE_LIMIT) as Record<string, unknown>[]);

	// One purge is one record however many of the entry's pins it covered: the
	// rows differ only in which pin matched, which `DISTINCT` keeps apart, and
	// the listing counts the same purge once (`COUNT(DISTINCT purge_id)`).
	const byPurgeId = new Map<string, CacheEntryPurgeRecord>();

	for (const row of rows) {
		const purgeId = row['purge_id'] as string;

		if (byPurgeId.has(purgeId)) {
			continue;
		}

		byPurgeId.set(purgeId, {
			time: new Date(row['time'] as string).getTime(),
			mode: row['mode'] as CachePurgeMode,
			collection: (row['collection'] as string | null) ?? null,
			// Empty is how the collection reach spells "named no pin"; null says
			// it outward, so a reader cannot mistake it for a pin called ''.
			scopedCachePin: (row['scoped_cache_pin'] as string) || null,
			evicted: row['evicted'] === null
				? null
				: Number(row['evicted']),
		});
	}

	// Re-sorted across the reaches, which were each newest-first on their own.
	return [...byPurgeId.values()]
		.sort((a, b) => b.time - a.time)
		.slice(0, CACHE_ENTRY_PURGE_LIMIT);
}

/**
 * The descriptor behind a Redis key.
 *
 * `cache_key` is tried first and answers on any install that hashes, where both
 * columns hold the same digest and that one is the primary key. Only a readable
 * key (`CACHE_KEY_HASH_ENABLED=false`) falls through to `redis_key`, which is
 * TEXT — unindexed, since MySQL cannot index it without a prefix length, and the
 * scan is paid once per inspection rather than on any hot path.
 *
 * The primary-key arm goes first for a second reason: `redis_key` defaults to
 * `''` on rows written before it existed and on anomaly locators, so an empty
 * probe would match all of them at once.
 *
 * A locator answers null like a key with no descriptor at all: `last_filled` is
 * nullable exactly so that a descriptor written at an anomaly site can say the
 * response was never cached, and there is no fill to measure anything from. The
 * entries listing draws the same line with `WHERE last_filled IS NOT NULL`.
 */
export async function readCacheDescriptorForRedisKey(
	redisKey: string,
): Promise<{ cacheKey: string; lastFilled: Date; auditedAt: Date | null } | null> {
	if (!cacheStatsConfigured() || redisKey === '') {
		return null;
	}

	const db = getDatabase();

	const byIdentity = await db('directus_cache_stats_descriptors')
		.where('cache_key', redisKey)
		.first('cache_key', 'last_filled', 'audited_at');

	const found = byIdentity ?? await db('directus_cache_stats_descriptors')
		.where('redis_key', redisKey)
		.first('cache_key', 'last_filled', 'audited_at');

	// `new Date(null)` is the epoch, so a locator would otherwise report having
	// been filled on 1970-01-01 and take every purge recorded since with it.
	if (found === undefined || found['last_filled'] === null) {
		return null;
	}

	return {
		cacheKey: found['cache_key'] as string,
		lastFilled: new Date(found['last_filled'] as string),
		auditedAt: found['audited_at'] === null
			? null
			: new Date(found['audited_at'] as string),
	};
}

/** What the audit needs to replay one entry: its request, as sent, and its pins. */
export interface CacheAuditDescriptor extends CacheAuditQueueRow {
	/** The pins it was filled under, in the printable form the purge side joins on. */
	scopedCachePins: string[];
}

/** A descriptor as the queue hands it out: the pins come once it is known live. */
export interface CacheAuditQueueRow {
	cacheKey: string;
	redisKey: string;
	method: string;
	path: string;
	collection: string | null;
	userId: string | null;
	query: string;
	lastFilled: Date;
}

/** The narrowing a queue read is asked for; both name a descriptor column. */
export interface CacheAuditQueueFilter {
	user?: string | undefined;
	collection?: string | undefined;
}

/**
 * The next descriptors due an audit, least recently verified first: never
 * audited and filled longest ago ahead, a refill counting as verified as of
 * its fill. The descriptor table is the audit's index rather than Redis: an
 * entry is only replayable from its descriptor, and a dimension row sorts
 * and pages where a `SCAN` neither orders nor promises to yield a key once.
 *
 * `before` — when the run began — bounds the queue to what it has not
 * stamped: a row it advanced past sorts to the end, and reading the queue
 * again without the bound would wrap around into it. A row a concurrent run
 * stamped meanwhile falls out the same way, so two runs share the queue
 * rather than replay it twice; so does one refilled since the run began.
 *
 * Read by `redis_key`, which is what the cache is asked for: it differs from
 * `cache_key` once `CACHE_KEY_HASH_ENABLED` is off, and is `''` on a row
 * written before the column existed — nothing to fetch by, so left out.
 *
 * Without pins: a page can describe entries the cache has dropped since,
 * and the pins are for the replay of the ones it still holds — the audit
 * asks `readScopedCacheEntryPins` for those once the cache has said which.
 * A descriptor the audit already found gone is out of the queue until its
 * next fill (`retireCacheAuditQueue`): on a cache whose entries live hours
 * and whose stats live weeks, most descriptors are that, and each would
 * otherwise cost every round an `EXISTS` and a stamp.
 */
export async function readCacheAuditQueue(
	count: number,
	before: Date,
	filter: CacheAuditQueueFilter = {},
): Promise<CacheAuditQueueRow[]> {
	if (!cacheStatsConfigured() || count <= 0) {
		return [];
	}

	const db = getDatabase();

	const query = db('directus_cache_stats_descriptors')
		.whereNotNull('last_filled')
		.whereNot('redis_key', '')
		.whereNull('gone_at')
		.whereRaw(`${CACHE_ENTRY_VERIFIED_AT} < ?`, [before])
		.orderByRaw(CACHE_ENTRY_VERIFIED_AT)
		// One run stamps a page at one instant: the older fill goes first among them.
		.orderBy('last_filled', 'asc')
		.limit(count)
		.select(
			'cache_key',
			'redis_key',
			'method',
			'path',
			'collection',
			'user_id',
			'query',
			'last_filled',
		);

	if (filter.user !== undefined) {
		query.where('user_id', filter.user);
	}

	if (filter.collection !== undefined) {
		query.where('collection', filter.collection);
	}

	const rows: Record<string, unknown>[] = await query;

	return rows.map((row) => {
		return {
			cacheKey: row['cache_key'] as string,
			redisKey: row['redis_key'] as string,
			method: row['method'] as string,
			path: row['path'] as string,
			collection: (row['collection'] as string | null) ?? null,
			userId: (row['user_id'] as string | null) ?? null,
			query: row['query'] as string,
			lastFilled: new Date(row['last_filled'] as string),
		};
	});
}

/**
 * The pins these entries were filled under, by cache key; a key with none
 * recorded is absent. One query for a batch, sized by the caller.
 */
export async function readScopedCacheEntryPins(
	cacheKeys: string[],
): Promise<Map<string, string[]>> {
	const pinsByCacheKey = new Map<string, string[]>();

	if (!cacheStatsConfigured() || cacheKeys.length === 0) {
		return pinsByCacheKey;
	}

	const pinRows: Record<string, unknown>[] = await getDatabase()(
		'directus_cache_stats_scoped_entry_pins',
	)
		.whereIn('cache_key', cacheKeys)
		.select('cache_key', 'scoped_cache_pin');

	for (const pinRow of pinRows) {
		const cacheKey = pinRow['cache_key'] as string;
		const pins = pinsByCacheKey.get(cacheKey) ?? [];
		pins.push(pinRow['scoped_cache_pin'] as string);
		pinsByCacheKey.set(cacheKey, pins);
	}

	return pinsByCacheKey;
}

/** How far the audit has got round the cache, as the panel reports it. */
export interface CacheAuditQueueState {
	/** Described entries the audit will get to: filled, with a key to fetch by. */
	size: number;
	/** Of those, the ones no run has replayed yet. */
	neverAudited: number;
	/**
	 * The oldest moment any of them was last known to answer what the database
	 * does: every entry has been verified since. Null with nothing queued.
	 */
	verifiedSince: number | null;
}

/**
 * The guarantee the audit gives right now: everything it will get to, how much
 * of it no run has seen, and how far back the least recently verified entry
 * is — the same rows and the same expression the queue orders on, so the
 * horizon is exactly what the next run takes first. A descriptor whose entry
 * went since the audit last saw it is counted along: only the cache tells,
 * and the next run retires it.
 */
export async function readCacheAuditQueueState(): Promise<CacheAuditQueueState> {
	if (!cacheStatsConfigured()) {
		return { size: 0, neverAudited: 0, verifiedSince: null };
	}

	const db = getDatabase();

	const row: Record<string, unknown> | undefined = await db(
		'directus_cache_stats_descriptors',
	)
		.whereNotNull('last_filled')
		.whereNot('redis_key', '')
		.whereNull('gone_at')
		.first(
			db.raw('COUNT(*) AS size'),
			db.raw('SUM(CASE WHEN audited_at IS NULL THEN 1 ELSE 0 END) AS never_audited'),
			db.raw(`MIN(${CACHE_ENTRY_VERIFIED_AT}) AS verified_since`),
		);

	return {
		size: Number(row?.['size'] ?? 0),
		neverAudited: Number(row?.['never_audited'] ?? 0),
		verifiedSince: row?.['verified_since'] == null
			? null
			: new Date(row['verified_since'] as string).getTime(),
	};
}

/**
 * Move the queue past these descriptors: stamped `audited_at`, they sort
 * behind everything verified earlier.
 * Stamped before the replay, not after, so a run examines what it claimed
 * and a concurrent one takes the rest — and a run that dies mid-page costs
 * those entries one turn, not the queue a second replay of them.
 */
export async function advanceCacheAuditQueue(
	cacheKeys: string[],
	at: Date,
): Promise<void> {
	if (cacheKeys.length === 0) {
		return;
	}

	await getDatabase()('directus_cache_stats_descriptors')
		.whereIn('cache_key', cacheKeys)
		.update({ audited_at: at });
}

/**
 * Take the descriptors whose entry the cache no longer holds out of the
 * queue, as of when the cache was asked: they describe nothing to replay
 * until the next fill, and the fill's own write clears the stamp.
 * A fill drained between the ask and this stamp is left alone — its
 * `last_filled` is past the ask — so an entry back in the cache is never
 * retired on the strength of a look that predates it.
 */
export async function retireCacheAuditQueue(
	cacheKeys: string[],
	askedAt: Date,
): Promise<void> {
	if (cacheKeys.length === 0) {
		return;
	}

	await getDatabase()('directus_cache_stats_descriptors')
		.whereIn('cache_key', cacheKeys)
		.where('last_filled', '<=', askedAt)
		.update({ gone_at: askedAt });
}

/**
 * The URL a descriptor no longer stores. A GET's is its path plus the query
 * string it carried, which is why `query` holds that string verbatim; a GraphQL
 * read has none, its document travelling in a POST body.
 */
function descriptorUrl(path: string, query: string): string {
	if (path.startsWith('/graphql')) {
		return '';
	}

	// A row written before `query` held the raw string carries the sanitized
	// JSON reading of it instead, which rebuilds nothing. Those age out.
	if (query === '' || query.startsWith('{')) {
		return path;
	}

	return `${path}?${query}`;
}

/**
 * Recent cache activity for the admin page: windowed hits (fact) ranked on
 * their own, then paired with the descriptor (dimension, survives retention).
 * Not a live view — an entry evicted or expired inside the window still shows
 * until its events age out.
 */
export async function listCacheEntries(
	windowMs?: number,
): Promise<CacheEntryRecord[]> {
	if (!cacheStatsConfigured()) {
		return [];
	}

	const db = getDatabase();

	const since = new Date(
		Date.now() - clampCacheStatsWindow(windowMs ?? DEFAULT_CACHE_ENTRIES_WINDOW),
	);

	const eventAggregateSelects: (string | Knex.Raw)[] = [
		'e.cache_key',
		db.raw('SUM(CASE WHEN e.kind = 0 THEN 1 ELSE 0 END) AS hits'),
		db.raw('SUM(CASE WHEN e.kind = 1 THEN 1 ELSE 0 END) AS misses'),
		db.raw('SUM(CASE WHEN e.kind = 2 THEN 1 ELSE 0 END) AS fills'),
		db.raw('MAX(CASE WHEN e.kind = 0 THEN e.time END) AS last_hit_at'),
		db.raw('MAX(e.ttl_ms) AS ttl_ms'),
		db.raw('AVG(CASE WHEN e.kind = 0 THEN e.duration_ms END) AS hit_ms'),
	];

	if (db.client.config.client === 'pg') {
		// Recommended TTL = p95 of the re-request age distribution: hit ages plus
		// near-expiry miss ages (ttl + gap). An ordered-set aggregate, so Postgres
		// only — plain-DB installs get null (the telemetry targets Timescale).
		eventAggregateSelects.push(
			db.raw(
				'percentile_cont(0.95) WITHIN GROUP (ORDER BY '
				+ 'CASE WHEN e.kind = 0 THEN e.age_ms ELSE e.ttl_ms + e.gap_ms END) '
				+ 'FILTER (WHERE e.kind = 0 OR e.gap_ms IS NOT NULL) '
				+ 'AS recommended_ttl_ms',
			),
		);
	}

	// Grouped on the event's own key alone: the descriptor's thirteen columns are
	// dimensions OF that key, so carrying them through the aggregate widens the
	// grouping key for nothing. Measured on production it is ~10% cheaper and
	// spills the same 125 MB — the event row count drives the spill, not the width.
	const eventAggregateRows = await db('directus_cache_stats_events as e')
		.where('e.time', '>', since)
		// Anomaly locators (never filled) resolve as anomaly rows, not cache entries.
		// A semi-join, so excluding them adds no column to the grouping key.
		.whereExists((filledDescriptor) => {
			filledDescriptor
				.select(db.raw('1'))
				.from('directus_cache_stats_descriptors as d')
				.whereRaw('?? = ??', ['d.cache_key', 'e.cache_key'])
				.whereNotNull('d.last_filled');
		})
		.groupBy('e.cache_key')
		.orderBy('hits', 'desc')
		.orderBy('e.cache_key', 'asc')
		.limit(CACHE_STATS_LISTING_LIMIT)
		.select(eventAggregateSelects);

	const listedKeys = eventAggregateRows.map((row: Record<string, unknown>) => {
		return String(row['cache_key']);
	});

	// A primary-key read over the listed keys only, so the dimension columns never
	// reach the aggregate above.
	const descriptorRows = listedKeys.length === 0
		? []
		: await db('directus_cache_stats_descriptors as d')
			.leftJoin('directus_users as u', 'u.id', 'd.user_id')
			.whereIn('d.cache_key', listedKeys)
			.select(
				'd.cache_key',
				'd.redis_key',
				'd.coarse',
				'd.method',
				'd.path',
				'd.collection',
				'd.user_id',
				'u.first_name as user_first_name',
				'u.last_name as user_last_name',
				'd.query',
				'd.bytes',
				'd.fill_ms',
				'd.last_filled',
				'd.audited_at',
			);

	const descriptorsByKey = new Map<string, Record<string, unknown>>(
		descriptorRows.map((row: Record<string, unknown>) => {
			return [String(row['cache_key']), row];
		}),
	);

	// Reaped between the two reads: the semi-join saw a descriptor the lookup no
	// longer finds, and an entry with no dimension row has nothing to show.
	const rows = eventAggregateRows.flatMap((row: Record<string, unknown>) => {
		const descriptor = descriptorsByKey.get(String(row['cache_key']));

		return descriptor === undefined
			? []
			: [{ ...descriptor, ...row }];
	});

	// Counted in its own pass rather than joined in above: entry_pins × purge_pins
	// multiplies the descriptor's rows, which would inflate the hit/miss/fill SUMs
	// beside it. DISTINCT on the purge id so a purge covering two of an entry's
	// pins counts once.
	const purgesByKey = new Map<string, number>();

	if (listedKeys.length > 0) {
		// Summed rather than merged: a purge names a pin or names a collection and
		// never both, so the two reaches cannot double-count one of them.
		for (const reach of SCOPED_CACHE_PURGE_REACHES) {
			const counted = await scopedCachePurgeCoverage(db, reach, listedKeys, since)
				.groupBy('et.cache_key')
				.select(
					'et.cache_key',
					db.raw('COUNT(DISTINCT pt.purge_id) AS purges'),
				);

			for (const row of counted as Record<string, unknown>[]) {
				const cacheKey = row['cache_key'] as string;
				const already = purgesByKey.get(cacheKey) ?? 0;
				purgesByKey.set(cacheKey, already + Number(row['purges'] ?? 0));
			}
		}
	}

	const accountRows = await fetchEntryAccountRows(db, rows);

	return rows.map((row: Record<string, unknown>) => {
		const createdAt = new Date(row['last_filled'] as string).getTime();

		const ttlMs = row['ttl_ms'] === null
			? null
			: Number(row['ttl_ms']);

		const lastHit = row['last_hit_at'] as string | null;
		const userId = (row['user_id'] as string | null) || null;

		const auditedAt = row['audited_at'] == null
			? null
			: new Date(row['audited_at'] as string).getTime();

		return {
			key: row['cache_key'] as string,
			purges: purgesByKey.get(row['cache_key'] as string) ?? 0,
			redisKey: row['redis_key'] as string,
			coarse: Boolean(row['coarse']),
			method: row['method'] as string,
			path: row['path'] as string,
			collection: (row['collection'] as string | null) || null,
			user: userId === null
				? null
				: toCacheEntryUser(userId, row, accountRows),
			query: (row['query'] as string) ?? '',
			url: descriptorUrl(
				row['path'] as string,
				(row['query'] as string) ?? '',
			),
			size: Number(row['bytes'] ?? 0),
			hits: Number(row['hits'] ?? 0),
			misses: Number(row['misses'] ?? 0),
			fills: Number(row['fills'] ?? 0),
			fillMs: row['fill_ms'] === null
				? null
				: Number(row['fill_ms']),
			hitMs: row['hit_ms'] === null || row['hit_ms'] === undefined
				? null
				: Math.round(Number(row['hit_ms'])),
			ttlMs,
			recommendedTtlMs: row['recommended_ttl_ms'] == null
				? null
				: Math.round(Number(row['recommended_ttl_ms'])),
			createdAt,
			expiresAt: ttlMs === null
				? null
				: createdAt + ttlMs,
			lastHitAt: lastHit
				? new Date(lastHit).getTime()
				: null,
			auditedAt,
			verifiedAt: Math.max(createdAt, auditedAt ?? 0),
		};
	});
}

/**
 * Response-latency percentiles per tree node, for ranking endpoints by what a
 * cache miss actually costs.
 *
 * - Two grouping sets in one pass: `(path, method, query)` matches the query
 *   nodes of the page's tree, `(path)` the endpoint nodes above them.
 * - Each set aggregates the raw events, so an endpoint's p95 is the p95 of its
 *   own requests — not a rollup of its children's percentiles, which would not
 *   be a percentile at all.
 * - One entry per metric the timeseries chart also draws, over the same kinds:
 *   `response` pools everything timed, `miss` the compute kinds 2/3/4, `anomaly`
 *   and `fill` the flagged and cached slices of those, `hit` a serve straight
 *   from cache.
 * - `percentile_cont` is an ordered-set aggregate: Postgres only, like
 *   `recommendedTtlMs`. Other dialects get an empty list and the tree drops the
 *   percentile columns.
 */
export async function listCacheGroupLatencies(
	windowMs?: number,
): Promise<CacheGroupLatencyRecord[]> {
	const db = getDatabase();

	if (!cacheStatsConfigured() || db.client.config.client !== 'pg') {
		return [];
	}

	const since = new Date(
		Date.now() - clampCacheStatsWindow(windowMs ?? DEFAULT_CACHE_LATENCIES_WINDOW),
	);

	const pct = (p: number, filter: string) => {
		return `percentile_cont(${p}) WITHIN GROUP (ORDER BY e.duration_ms) `
			+ `FILTER (WHERE ${filter})`;
	};

	// Kind 1 is a bare miss count with no timing, so `response` pools 0/2/3/4 —
	// the same set the chart's Response curve draws.
	const metricKinds: Record<CacheLatencyMetric, string> = {
		response: 'e.kind IN (0, 2, 3, 4)',
		miss: 'e.kind IN (2, 3, 4)',
		anomaly: 'e.kind = 3',
		fill: 'e.kind = 2',
		hit: 'e.kind = 0',
	};

	const percentileSelects = CACHE_LATENCY_METRICS.flatMap((metric) => {
		return [0.5, 0.95, 0.99].map((quantile) => {
			const column = `${metric}_p${Math.round(quantile * 100)}`;

			return db.raw(`${pct(quantile, metricKinds[metric])} AS ${column}`);
		});
	});

	const rows = await db('directus_cache_stats_descriptors as d')
		.join('directus_cache_stats_events as e', 'e.cache_key', 'd.cache_key')
		.where('e.time', '>', since)
		.whereIn('e.kind', [0, 2, 3, 4])
		.whereNotNull('e.duration_ms')
		.whereNotNull('d.last_filled')
		.groupByRaw('GROUPING SETS ((d.path, d.method, d.query), (d.path))')
		.select(
			'd.path',
			// Null in a grouping-set row is ambiguous — it can be the rolled-up
			// column or a genuinely null value. GROUPING() disambiguates: 1 = this
			// row aggregates over the column.
			db.raw('GROUPING(d.method) AS method_rolled_up'),
			'd.method',
			'd.query',
			...percentileSelects,
		);

	function metricPercentiles(
		row: Record<string, unknown>,
		metric: CacheLatencyMetric,
	): CacheLatencyPercentiles {
		function millis(column: string): number | null {
			const value = row[`${metric}_${column}`];

			return value == null
				? null
				: Math.round(Number(value));
		}

		return { p50: millis('p50'), p95: millis('p95'), p99: millis('p99') };
	}

	return rows.map((row: Record<string, unknown>) => {
		const rolledUp = Number(row['method_rolled_up']) === 1;

		return {
			path: row['path'] as string,
			method: rolledUp
				? null
				: (row['method'] as string),
			query: rolledUp
				? null
				: ((row['query'] as string) ?? ''),
			response: metricPercentiles(row, 'response'),
			miss: metricPercentiles(row, 'miss'),
			anomaly: metricPercentiles(row, 'anomaly'),
			fill: metricPercentiles(row, 'fill'),
			hit: metricPercentiles(row, 'hit'),
		};
	});
}

/**
 * Evict a single cached response: the value + its `__expires_at`/`__pins`
 * siblings. Best-effort — a no-op if it already expired. The descriptor lingers
 * until the reaper prunes it.
 */
export async function evictCacheEntry(
	cache: Keyv,
	redisKey: string,
): Promise<boolean> {
	// Proven rather than trusted. Keyv reports a store error by emitting `error`
	// and answering `undefined`, so a swallowed delete is indistinguishable from a
	// successful one at the call site — which is exactly what the in-flight purge
	// guard must not assume, its whole job being to leave nothing stale behind.
	// The proof is a probe of the store, not a read-back of the key: two
	// identical reads fill the same key, so the one evicting can find the other's
	// fill where its own was — a live entry, not a swallowed delete — and
	// recording that would have the drain purge every pin it carries (#507).
	try {
		await cache.delete(redisKey);
		await cache.delete(cacheExpiresAtKey(redisKey));
		await cache.delete(cachePinsKey(redisKey));

		return await cacheStoreDropsEntries(cache);
	}
	catch {
		return false;
	}
}

// Evict every currently-described entry on a path. Returns the count attempted.
export async function evictCacheEntriesForPath(
	cache: Keyv,
	path: string,
): Promise<number> {
	if (!cacheStatsConfigured()) {
		return 0;
	}

	const keys = await getDatabase()('directus_cache_stats_descriptors')
		.where({ path })
		.pluck('redis_key');

	await Promise.all(keys.map((key: string) => evictCacheEntry(cache, key)));

	return keys.length;
}

/**
 * Nothing in `referencingTable` points at this dimension row's key.
 *
 * `NOT EXISTS` rather than the `NOT IN (SELECT DISTINCT …)` it replaces: the
 * anti-join stops at the first matching row per key instead of hashing every
 * distinct key of a fact table into `work_mem`, which is what made the sweep
 * too expensive to run more often than daily.
 */
function whereUnreferencedBy(
	query: Knex.QueryBuilder,
	referencingTable: string,
	dimensionTable: string,
): void {
	const db = getDatabase();

	query.whereNotExists((referencing: Knex.QueryBuilder) => {
		referencing
			.select(db.raw('1'))
			.from(referencingTable)
			.whereRaw('??.cache_key = ??.cache_key', [
				referencingTable,
				dimensionTable,
			]);
	});
}

/**
 * Delete a bounded slate of orphan rows from a dimension table.
 *
 * - `scopeToOrphans` adds the table's own orphan rule to a SELECT; the keys it
 *   returns are then named in the DELETE, so no dialect has to support a LIMIT
 *   inside an IN subquery (MariaDB does not).
 * - Bounded because these run on a short cadence: a pass costs the same whether
 *   the table holds a thousand orphans or a million, and the next tick takes the
 *   rest. A short slate means the table is clean, so the loop stops there.
 */
async function reapDimensionOrphans(
	dimensionTable: string,
	scopeToOrphans: (query: Knex.QueryBuilder) => void,
	narrowSlate?: (rows: Record<string, string>[]) => Promise<string[]>,
): Promise<number> {
	const db = getDatabase();
	let reaped = 0;

	for (let pass = 0; pass < DIMENSION_REAP_PASSES; pass += 1) {
		const slate = db(dimensionTable)
			.select('cache_key')
			.limit(DIMENSION_REAP_BATCH);

		scopeToOrphans(slate);

		const rows: Record<string, string>[] = await slate;

		if (rows.length === 0) {
			return reaped;
		}

		// A pin table holds a row per key per pin, so a slate names fewer keys than
		// it read; the delete then takes every row each of those keys owns.
		const keys = [...new Set(narrowSlate
			? await narrowSlate(rows)
			: rows.map((row) => row['cache_key']!))];

		// A slate narrowed to nothing is a slate of rows something still needs. The
		// next pass reads them again and drops them again; the pass cap is what
		// keeps that from spinning, and the tick after this one moves on.
		if (keys.length > 0) {
			reaped += await db(dimensionTable)
				.whereIn('cache_key', keys)
				.delete();
		}

		if (rows.length < DIMENSION_REAP_BATCH) {
			return reaped;
		}
	}

	return reaped;
}

/**
 * The slate's keys whose cached entry is gone, which is what makes a descriptor
 * an orphan: it describes one entry, and it has nothing left to describe once
 * that entry is out of the cache.
 *
 * - `hasMany` is one round-trip of EXISTS for the whole slate and never
 *   transfers a value, so a slate of descriptors costs about what a single get
 *   would.
 * - Keyv owns the key prefixing and this does not rebuild it. The raw key is
 *   namespaced twice over — `<ns>_response::<ns>_response:<key>` on the
 *   deployment this was checked against — because the store prefixes what Keyv
 *   already prefixed, and a version bump moving that would silently turn every
 *   descriptor into an orphan.
 * - No cache at all (memory store off, Redis down) ⇒ nothing is live, which is
 *   the same answer the reaper's other two rules already give.
 */
async function cacheKeysWithNoLiveEntry( // eslint-disable-line local/no-single-caller-function -- passed by name to the reaper, where an inline arrow would bury the rule
	rows: Record<string, string>[],
): Promise<string[]> {
	// Dynamic because cache.ts reaches this module through scoped-cache.ts; the
	// same hop scoped-cache.ts takes to come back the other way.
	const { getCache } = await import('./cache.js');
	const { cache } = getCache();

	if (!cache) {
		return rows.map((row) => row['cache_key']!);
	}

	const live = await cache.hasMany(rows.map((row) => row['redis_key'] ?? ''));

	return rows
		.filter((_row, index) => live[index] !== true)
		.map((row) => row['cache_key']!);
}

/**
 * Prune descriptor rows that describe nothing any more: their cached entry is
 * gone AND no event or anomaly still names the key. Orphans left by a Directus
 * upgrade (new key generation) or a query combo that went quiet. Reproduces the
 * old Redis sidecar's TTL self-cleanup, which the dimension lacks.
 *
 * There is no age window in that rule, and there was one — ninety days from the
 * last fill. A window is a guess at when a descriptor stops being useful, and
 * the entry it describes answers that exactly.
 */
export async function reapCacheDescriptors(): Promise<number> {
	if (!cacheStatsConfigured()) {
		return 0;
	}

	const dimensionTable = 'directus_cache_stats_descriptors';

	return reapDimensionOrphans(
		dimensionTable,
		(query) => {
			// The liveness test below needs the key it is stored under, so the slate
			// carries it alongside the one the delete names.
			query.select('redis_key');

			// A re-anomalied dormant key keeps its descriptor for the anomaly join.
			whereUnreferencedBy(query, 'directus_cache_stats_events', dimensionTable);
			whereUnreferencedBy(query, 'directus_cache_stats_anomalies', dimensionTable);
		},
		cacheKeysWithNoLiveEntry,
	);
}

/**
 * Prune fact rows past the retention window. The cross-dialect bound on
 * `directus_cache_stats_events` growth: Timescale's own retention policy only
 * covers the hypertable path, so plain PG / MySQL / SQLite rely on this daily
 * sweep (and it's a harmless belt on Timescale, where chunk-drop already
 * reclaims older rows).
 */
export async function reapCacheEvents(): Promise<number> {
	if (!cacheStatsConfigured()) {
		return 0;
	}

	const cutoff = new Date(Date.now() - retentionMs());

	return getDatabase()('directus_cache_stats_events')
		.where('time', '<', cutoff)
		.delete();
}

/**
 * Prune purge-pin rows past the retention window, alongside the purges they
 * belong to — the join half ages out with the fact half or it would outlive it
 * and keep claiming coverage for purges nothing remembers.
 */
export async function reapScopedCachePurgePins(): Promise<number> {
	if (!cacheStatsConfigured()) {
		return 0;
	}

	const cutoff = new Date(Date.now() - retentionMs());

	return getDatabase()('directus_cache_stats_scoped_purge_pins')
		.where('time', '<', cutoff)
		.delete();
}

/**
 * Drop pin rows whose entry no longer has a descriptor. The pins are a dimension
 * of the entry, so they follow it out rather than accumulating for keys that
 * stopped appearing.
 */
export async function reapScopedCacheEntryPins(): Promise<number> {
	if (!cacheStatsConfigured()) {
		return 0;
	}

	const dimensionTable = 'directus_cache_stats_scoped_entry_pins';

	return reapDimensionOrphans(dimensionTable, (query) => {
		whereUnreferencedBy(query, 'directus_cache_stats_descriptors', dimensionTable);
	});
}

/**
 * Prune purge rows past the retention window. Bounded like every other fact
 * table here: a purge row is written per mutation, so an unswept table grows
 * with the write workload rather than with the cache.
 */
export async function reapCachePurges(): Promise<number> {
	if (!cacheStatsConfigured()) {
		return 0;
	}

	const cutoff = new Date(Date.now() - retentionMs());

	return getDatabase()('directus_cache_stats_purges')
		.where('time', '<', cutoff)
		.delete();
}

/**
 * Recent cache anomalies for the admin page, grouped by cache_key+reason and shown
 * under each path/method/query node, with an occurrence count. Windowed like the
 * entries listing; older rows are reaped.
 */
export async function listCacheAnomalies(
	windowMs?: number,
): Promise<CacheAnomalyRecord[]> {
	if (!cacheStatsConfigured()) {
		return [];
	}

	const db = getDatabase();
	const since = new Date(Date.now() - clampCacheStatsWindow(windowMs));

	// Join the descriptor for path/method/query — a (cache_key, reason) pair lands
	// at its node. The inner join holds because a descriptor outlives its anomalies:
	// one of them referencing it is itself a reason the reaper keeps it.
	const rows = await db('directus_cache_stats_anomalies as a')
		.join('directus_cache_stats_descriptors as d', 'd.cache_key', 'a.cache_key')
		.where('a.time', '>', since)
		.groupBy('a.cache_key', 'a.reason', 'd.path', 'd.method', 'd.query')
		.select(
			'a.cache_key',
			'a.reason',
			'd.path',
			'd.method',
			'd.query',
			db.raw('COUNT(*) AS count'),
			db.raw('MAX(a.detail) AS sample'),
			db.raw('MAX(a.time) AS last_seen'),
		)
		.orderBy('count', 'desc')
		.orderBy('a.cache_key', 'asc')
		.orderBy('a.reason', 'asc')
		.limit(CACHE_STATS_LISTING_LIMIT);

	return rows.map((row: Record<string, unknown>) => {
		return {
			cacheKey: row['cache_key'] as string,
			// A node still on the build before 20260924B queues its drift under
			// the old name, and the drain stores the reason as it came.
			reason: (row['reason'] === 'tag_drift'
				? 'pin_drift'
				: row['reason']) as CacheAnomalyReason,
			path: row['path'] as string,
			method: row['method'] as string,
			query: (row['query'] as string) ?? '',
			url: descriptorUrl(
				row['path'] as string,
				(row['query'] as string) ?? '',
			),
			count: Number(row['count'] ?? 0),
			sample: (row['sample'] as string | null) || null,
			lastSeen: new Date(row['last_seen'] as string).getTime(),
		};
	});
}

// Prune anomaly rows past the retention window, like the events reap.
export async function reapCacheAnomalies(): Promise<number> {
	if (!cacheStatsConfigured()) {
		return 0;
	}

	const cutoff = new Date(Date.now() - retentionMs());

	return getDatabase()('directus_cache_stats_anomalies')
		.where('time', '<', cutoff)
		.delete();
}

/**
 * The range a requested bucket count has to fall in. Exported so that the schema
 * publishing the argument, the guard refusing it and the clamp below all name
 * one bound rather than three that can drift.
 */
export const CACHE_TIMESERIES_MIN_BUCKETS = 1;
export const CACHE_TIMESERIES_MAX_BUCKETS = 500;

/**
 * Append a marker for an admin cache action (a TTL change, a flush) so the cache
 * page can plot it over the timeseries. Recorded unconditionally — NOT gated on
 * cache-stats — so a change made while stats were off still shows once they return.
 * `detail` carries the new TTL value (`ttl_change`) or the joined targets (`flush`).
 */
export async function recordCacheConfigEvent(
	kind: CacheConfigEvent['kind'],
	detail: string | null,
): Promise<void> {
	await getDatabase()('directus_cache_stats_config_events').insert({
		time: new Date(),
		kind,
		detail,
	});
}

/**
 * A `ttl_change` marker's value in ms. `null` detail is a CLEARED override, which
 * hands the TTL back to env `CACHE_TTL` — so it resolves to the env value, not to
 * "unknown".
 *
 * That env value is read NOW, not as of the marker: a clear recorded while
 * `CACHE_TTL` was `5m`, replayed after a deploy moved it to `1h`, draws `1h` over a
 * period that ran at `5m`. Closing that would mean recording the resolved value in
 * `detail` at write time; until then a clear is only as accurate as env is stable.
 */
function markerTtlMs(detail: string | null): number | null {
	const env = useEnv();

	return getMilliseconds(detail ?? env['CACHE_TTL']) ?? null;
}

/**
 * The TTL in force over each bucket, replaying the `ttl_change` markers across the
 * grid. `seedTtlMs` is what the window opened on — the last change before it, or
 * `null` when none is recorded, in which case the leading buckets stay `null` rather
 * than inheriting a value from a change that had not happened yet.
 *
 * A change applies from the bucket that CONTAINS it onward: a bucket is a span, and
 * the value that ends it is the one a reader is asking about when the marker sits on
 * it. Exported for its own tests — the reconstruction is the whole point of the
 * series and is worth pinning without a database.
 */
export function effectiveTtlByBucket(
	bucketTimes: number[],
	changes: { time: number; ttlMs: number | null }[],
	seedTtlMs: number | null,
): (number | null)[] {
	const ordered = [...changes].sort((a, b) => a.time - b.time);
	let pending = 0;
	let inForce = seedTtlMs;

	return bucketTimes.map((_bucketTime, index) => {
		// Every change landing before this bucket ends has applied by the time the
		// bucket closes. The last bucket has no successor, so it runs to the window end.
		const bucketEnd = bucketTimes[index + 1] ?? Infinity;

		while (pending < ordered.length && ordered[pending]!.time < bucketEnd) {
			inForce = ordered[pending]!.ttlMs;
			pending++;
		}

		return inForce;
	});
}

/**
 * Bucketed hits / misses / anomalies + the effective TTL curve over `windowMs`, plus
 * the discrete config-event markers in the same window. The curves come from the
 * stats tables (only populated when stats are configured) and the bucketing is
 * Postgres-only, like `recommended_ttl`; markers come from their own always-recorded
 * table, so they surface even with stats off (over otherwise-empty curves).
 */
export async function readCacheTimeseries(
	windowMs?: number,
	buckets = 60,
): Promise<CacheTimeseries> {
	const db = getDatabase();
	const windowLen = clampCacheStatsWindow(windowMs);
	const now = Date.now();

	const bucketCount = Math.min(
		Math.max(Math.trunc(buckets), CACHE_TIMESERIES_MIN_BUCKETS),
		CACHE_TIMESERIES_MAX_BUCKETS,
	);

	const bucketSec = Math.max(1, Math.ceil(windowLen / bucketCount / 1000));
	const bucketMs = bucketSec * 1000;

	// Anchor the grid to a fixed bucketSec boundary so a fast (1s) refresh doesn't
	// re-quantize every bucket — otherwise the whole curve crawls on each tick. Only
	// the newest bucket fills as `now` advances; the grid steps by one whole bucket
	// when `now` crosses a boundary. The last slot is the bucket CONTAINING now, so
	// the most recent traffic is never dropped off the edge.
	const anchorMs = Math.floor(now / bucketMs) * bucketMs;
	const sinceMs = anchorMs - (bucketCount - 1) * bucketMs;
	const since = new Date(sinceMs);

	const markerRows = await db('directus_cache_stats_config_events')
		.where('time', '>', since)
		.orderBy('time', 'asc')
		.select('time', 'kind', 'detail');

	const markers: CacheConfigEvent[] = markerRows.map(
		(row: Record<string, unknown>) => {
			return {
				time: new Date(row['time'] as string).getTime(),
				kind: row['kind'] as CacheConfigEvent['kind'],
				detail: (row['detail'] as string | null) ?? null,
			};
		},
	);

	const effective = resolvedCacheTtl();

	const effectiveTtl = typeof effective === 'string' && effective !== ''
		? effective
		: null;

	// Bucket by whole seconds ELAPSED since the anchored `since` (an interval
	// difference): index is 0-based (0 = oldest, bucketCount-1 = the bucket holding
	// now) and immune to the column's storage timezone. `since` itself is bucket-
	// aligned above so the grid is stable across refreshes.
	const dense: CacheTimeseriesBucket[] = Array.from(
		{ length: bucketCount },
		(_unused, index) => {
			return {
				t: sinceMs + index * bucketSec * 1000,
				hits: 0,
				misses: 0,
				fills: 0,
				anomalies: 0,
				purges: 0,
				coarsePurges: 0,
				purgedEntries: 0,
				purgeP50: null,
				purgeP95: null,
				purgeP99: null,
				ttlMs: null,
				effectiveTtlMs: null,
				hitP50: null,
				hitP95: null,
				hitP99: null,
				fillP50: null,
				fillP95: null,
				fillP99: null,
				anomalyP50: null,
				anomalyP95: null,
				anomalyP99: null,
				missP50: null,
				missP95: null,
				missP99: null,
				bothP50: null,
				bothP95: null,
				bothP99: null,
			};
		},
	);

	// The window's own markers only say what changed INSIDE it; the value it opened on
	// comes from the last change before it. Without that lookup every window would
	// start unknown and the chart would back-fill its lead with a later value — the
	// exact conflation this series exists to stop (#343).
	const priorChange = await db('directus_cache_stats_config_events')
		.where('kind', 'ttl_change')
		.andWhere('time', '<=', since)
		.orderBy('time', 'desc')
		.first();

	const ttlChanges = markers
		.filter((marker) => marker.kind === 'ttl_change')
		.map((marker) => {
			return { time: marker.time, ttlMs: markerTtlMs(marker.detail) };
		});

	// No change inside the window means the value in force now held across all of it,
	// whatever the marker history — which is the ordinary case for a deployment that
	// never edited the TTL and so has no markers at all. Falling back to `null` there
	// would leave the series empty and the page looking broken. The lead is genuinely
	// unknown only when the window contains changes but nothing precedes them.
	function windowOpenedOn(): number | null {
		if (priorChange) {
			return markerTtlMs((priorChange['detail'] as string | null) ?? null);
		}

		return ttlChanges.length === 0
			? getMilliseconds(effective) ?? null
			: null;
	}

	const seedTtlMs = windowOpenedOn();

	effectiveTtlByBucket(dense.map((bucket) => bucket.t), ttlChanges, seedTtlMs)
		.forEach((ttlMs, index) => {
			dense[index]!.effectiveTtlMs = ttlMs;
		});

	if (!cacheStatsConfigured() || db.client.config.client !== 'pg') {
		return { buckets: dense, markers, effectiveTtl };
	}

	const bucketExpr = 'floor(extract(epoch from (time - ?::timestamptz)) / ?)';

	const eventRows = await db('directus_cache_stats_events')
		.where('time', '>', since)
		.groupByRaw('1')
		.select(
			db.raw(`${bucketExpr} AS bucket`, [since, bucketSec]),
			db.raw('SUM(CASE WHEN kind = 0 THEN 1 ELSE 0 END) AS hits'),
			db.raw('SUM(CASE WHEN kind = 1 THEN 1 ELSE 0 END) AS misses'),
			db.raw('SUM(CASE WHEN kind = 2 THEN 1 ELSE 0 END) AS fills'),
			db.raw('MAX(ttl_ms) AS ttl_ms'),
		);

	// Response-latency percentiles per bucket over duration_ms. Kind 0 = hit serve;
	// 2/3/4 = miss compute (fill / anomaly / other); the unfiltered aggregate pools
	// hits + all misses (both). Those kinds only, so the miss count (1) is skipped.
	const pct = (p: number, filter?: string) => {
		const base = `percentile_cont(${p}) WITHIN GROUP (ORDER BY duration_ms)`;

		return filter
			? `${base} FILTER (WHERE ${filter})`
			: base;
	};

	const latencyRows = await db('directus_cache_stats_events')
		.where('time', '>', since)
		.whereIn('kind', [0, 2, 3, 4])
		.whereNotNull('duration_ms')
		.groupByRaw('1')
		.select(
			db.raw(`${bucketExpr} AS bucket`, [since, bucketSec]),
			db.raw(`${pct(0.5, 'kind = 0')} AS hit_p50`),
			db.raw(`${pct(0.95, 'kind = 0')} AS hit_p95`),
			db.raw(`${pct(0.99, 'kind = 0')} AS hit_p99`),
			db.raw(`${pct(0.5, 'kind = 2')} AS fill_p50`),
			db.raw(`${pct(0.95, 'kind = 2')} AS fill_p95`),
			db.raw(`${pct(0.99, 'kind = 2')} AS fill_p99`),
			db.raw(`${pct(0.5, 'kind = 3')} AS anomaly_p50`),
			db.raw(`${pct(0.95, 'kind = 3')} AS anomaly_p95`),
			db.raw(`${pct(0.99, 'kind = 3')} AS anomaly_p99`),
			db.raw(`${pct(0.5, 'kind IN (2, 3, 4)')} AS miss_p50`),
			db.raw(`${pct(0.95, 'kind IN (2, 3, 4)')} AS miss_p95`),
			db.raw(`${pct(0.99, 'kind IN (2, 3, 4)')} AS miss_p99`),
			db.raw(`${pct(0.5)} AS both_p50`),
			db.raw(`${pct(0.95)} AS both_p95`),
			db.raw(`${pct(0.99)} AS both_p99`),
		);

	const anomalyRows = await db('directus_cache_stats_anomalies')
		.where('time', '>', since)
		.groupByRaw('1')
		.select(
			db.raw(`${bucketExpr} AS bucket`, [since, bucketSec]),
			db.raw('COUNT(*) AS count'),
		);

	// The drain is at-least-once: it acks the Redis stream only after the insert
	// commits, so a crash in between redelivers the batch and writes each purge
	// twice. Aggregating the rows straight would then double both the count and the
	// eviction total. A purge carries an id, and a redelivery repeats it verbatim,
	// so reading DISTINCT rows collapses the copies before anything is summed.
	// (The events fact has no id and cannot do this — hence the id here.)
	const distinctPurges = db('directus_cache_stats_purges')
		.where('time', '>', since)
		.distinct('purge_id', 'time', 'mode', 'evicted', 'duration_ms')
		.as('p');

	// A purge is one operation however many entries it deleted, so the count and
	// the eviction total are different questions and both are answered. The coarse
	// modes are split out here rather than in the app: they are what turns a purge
	// from the cache working into a hit ratio falling off a cliff.
	const purgeRows = await db(distinctPurges)
		.groupByRaw('1')
		.select(
			db.raw(`${bucketExpr} AS bucket`, [since, bucketSec]),
			db.raw('COUNT(*) AS count'),
			db.raw(
				"SUM(CASE WHEN mode IN ('collection', 'namespace') THEN 1 ELSE 0 END) "
				+ 'AS coarse',
			),
			db.raw('SUM(evicted) AS evicted'),
		);

	// Defensive clamp: a row at/after the next boundary (clock skew) would exceed the
	// last slot; fold it into the last bucket rather than drop it. `+=` in the count
	// loop because the fold can still collapse two DB buckets into one.
	function slotOf(bucket: unknown): number {
		return Math.min(Math.max(Number(bucket), 0), bucketCount - 1);
	}

	for (const row of eventRows as Record<string, unknown>[]) {
		const index = slotOf(row['bucket']);
		dense[index]!.hits += Number(row['hits'] ?? 0);
		dense[index]!.misses += Number(row['misses'] ?? 0);
		dense[index]!.fills += Number(row['fills'] ?? 0);

		if (row['ttl_ms'] != null) {
			dense[index]!.ttlMs = Number(row['ttl_ms']);
		}
	}

	for (const row of anomalyRows as Record<string, unknown>[]) {
		dense[slotOf(row['bucket'])]!.anomalies += Number(row['count'] ?? 0);
	}

	for (const row of purgeRows as Record<string, unknown>[]) {
		const index = slotOf(row['bucket']);
		dense[index]!.purges += Number(row['count'] ?? 0);
		dense[index]!.coarsePurges += Number(row['coarse'] ?? 0);
		dense[index]!.purgedEntries += Number(row['evicted'] ?? 0);
	}

	// A distinct grid (only kinds 0/2), so a latency bucket can't collide with a
	// count bucket — assign, don't accumulate. Null percentiles (no sample) stay null.
	function pctVal(value: unknown): number | null {
		return value == null
			? null
			: Number(value);
	}

	for (const row of latencyRows as Record<string, unknown>[]) {
		const slot = dense[slotOf(row['bucket'])]!;
		slot.hitP50 = pctVal(row['hit_p50']);
		slot.hitP95 = pctVal(row['hit_p95']);
		slot.hitP99 = pctVal(row['hit_p99']);
		slot.fillP50 = pctVal(row['fill_p50']);
		slot.fillP95 = pctVal(row['fill_p95']);
		slot.fillP99 = pctVal(row['fill_p99']);
		slot.anomalyP50 = pctVal(row['anomaly_p50']);
		slot.anomalyP95 = pctVal(row['anomaly_p95']);
		slot.anomalyP99 = pctVal(row['anomaly_p99']);
		slot.missP50 = pctVal(row['miss_p50']);
		slot.missP95 = pctVal(row['miss_p95']);
		slot.missP99 = pctVal(row['miss_p99']);
		slot.bothP50 = pctVal(row['both_p50']);
		slot.bothP95 = pctVal(row['both_p95']);
		slot.bothP99 = pctVal(row['both_p99']);
	}

	// A pass of its own because the durations live on the purges table, not on the
	// events fact every percentile above comes from — same `pct` window function,
	// a different grid. `pctVal`, so a bucket whose purges were never timed keeps
	// its null: an untimed purge is not an instant one.
	const purgeLatencyRows = await db(distinctPurges)
		.groupByRaw('1')
		.select(
			db.raw(`${bucketExpr} AS bucket`, [since, bucketSec]),
			db.raw(`${pct(0.5)} AS purge_p50`),
			db.raw(`${pct(0.95)} AS purge_p95`),
			db.raw(`${pct(0.99)} AS purge_p99`),
		);

	for (const row of purgeLatencyRows as Record<string, unknown>[]) {
		const slot = dense[slotOf(row['bucket'])]!;
		slot.purgeP50 = pctVal(row['purge_p50']);
		slot.purgeP95 = pctVal(row['purge_p95']);
		slot.purgeP99 = pctVal(row['purge_p99']);
	}

	return { buckets: dense, markers, effectiveTtl };
}

// Prune config-event markers past the retention window. Ungated (they are recorded
// unconditionally); wired into the stats reap cycle, so it only runs when stats are
// on — acceptable given how rarely admin cache actions happen.
export async function reapCacheConfigEvents(): Promise<number> {
	const cutoff = new Date(Date.now() - retentionMs());

	return getDatabase()('directus_cache_stats_config_events')
		.where('time', '<', cutoff)
		.delete();
}

/**
 * Hold the subsystem inside CACHE_STATS_MAX_BYTES by dropping its oldest
 * telemetry, so capture never has to stop to make room.
 *
 * - A chunk drop is the only thing that returns disk here: the row DELETE the
 *   reapers do leaves the space behind for the table to reuse. So the ring runs
 *   on the facts, which are chunked, and the dimensions are held by their own
 *   reaper instead (see reapDimensionOrphans).
 * - Which tables those are is this module's business; measuring them and cutting
 *   a chunk is the database's, so both go to the dialect helper by name. It has
 *   no idea they are cache telemetry, and the budget has no idea what a
 *   hypertable is.
 * - It runs whether capture is on or off. A subsystem that was disabled still
 *   holds every byte it wrote, and the flag is not what the budget is about.
 * - Evicting to a low watermark rather than to the line stops the ring cutting
 *   one chunk per tick for as long as writes keep it at the boundary.
 * - The floor keeps the newest telemetry whatever the budget says: a burst that
 *   filled the budget in an hour must not answer by deleting that hour.
 *
 * Nothing here disables capture any more. When the ring runs out of evictable
 * chunks and the subsystem is still over, it says so on the state the admin
 * page reads and keeps collecting; an admin toggling it off is the one thing
 * that stops it.
 */
export async function enforceCacheStatsBudget(): Promise<void> {
	const maxBytes = parseBytes(
		String(cacheSetting('stats_max_bytes') ?? ''),
	);

	// Dynamic because the helper index pulls every dialect, and each of those
	// reads the env as it loads — a static import puts that in the module graph
	// of everything importing this file, before its own mocks run.
	const { getHelpers } = await import('./database/helpers/index.js');
	const { schema } = getHelpers(getDatabase());

	// No budget configured, or one that does not parse: nothing to enforce.
	if (!maxBytes) {
		await clearCacheStatsBudgetAlert();
		return;
	}

	let bytes = await schema.getTablesSize(CACHE_STATS_TABLES);

	if (bytes === null || bytes <= maxBytes) {
		await clearCacheStatsBudgetAlert();
		return;
	}

	const logger = useLogger();
	const floor = new Date(Date.now() - CACHE_STATS_MIN_RETENTION);

	for (let drop = 0; drop < CACHE_STATS_EVICTIONS_PER_TICK; drop += 1) {
		const dropped = await schema.dropOldestChunk(CACHE_STATS_FACTS, floor);

		if (dropped === null) {
			const alert = `${bytes}B over the ${maxBytes}B budget, and every `
				+ `chunk left is newer than the retention floor`;

			logger.warn(`[cache-stats] ${alert}`);
			await useRedis().set(budgetAlertKey(), alert);
			return;
		}

		logger.info(
			`[cache-stats] evicted ${dropped.table} < `
			+ `${dropped.upTo.toISOString()} to stay inside budget`,
		);

		bytes = await schema.getTablesSize(CACHE_STATS_TABLES);

		if (bytes === null || bytes <= maxBytes * CACHE_STATS_BUDGET_LOW_WATER) {
			await clearCacheStatsBudgetAlert();
			return;
		}
	}

	// Still over after a tick's worth of drops, but with chunks left to take: the
	// next tick continues rather than this one running the table down in one go.
	await clearCacheStatsBudgetAlert();
}

async function clearCacheStatsBudgetAlert(): Promise<void> {
	await useRedis().del(budgetAlertKey());
}

// Bus channel that announces a flag change so every node flips at once (the
// Redis key stays the durable source of truth for a booting/missed node).
const TOGGLE_CHANNEL = 'cacheStatsToggled';

interface CacheStatsToggle {
	enabled: boolean;
}

/**
 * Re-apply the flag on every node the instant it changes — event-driven via the
 * shared bus (same pattern as cache.ts `schemaChanged`), replacing a per-node
 * poll. Boot still primes from the Redis key, so a node down for the publish
 * catches up on its next start.
 */
export function subscribeCacheStatsToggle(): void {
	if (!redisConfigAvailable()) {
		return;
	}

	useBus().subscribe<CacheStatsToggle>(TOGGLE_CHANNEL, () => {
		void refreshCacheStatsFlag();
	});
}

/**
 * Flip the runtime override for every node (bus publish) and this node now. An
 * admin is the only caller: nothing in here disables capture on its own, so the
 * flag says what a person asked for and nothing else.
 */
export async function setCacheStatsEnabled(enabled: boolean): Promise<void> {
	const redis = useRedis();

	await redis.set(flagKey(), enabled
		? '1'
		: '0');

	cacheStatsActiveFlag = enabled
		? cacheStatsConfigured()
		: false;

	// Announce so the other nodes re-read the key immediately, not on a poll.
	useBus().publish<CacheStatsToggle>(TOGGLE_CHANNEL, { enabled });
}

export async function getCacheStatsState(): Promise<CacheStatsState> {
	if (!cacheStatsConfigured()) {
		return {
			configured: false,
			enabled: false,
			budgetAlert: null,
			bufferLength: 0,
			droppedEvents: cacheEventBufferDropped,
		};
	}

	const redis = useRedis();

	return {
		configured: true,
		enabled: cacheStatsActiveFlag,
		budgetAlert: await redis.get(budgetAlertKey()),
		bufferLength: await redis.xlen(streamKey()),
		droppedEvents: cacheEventBufferDropped,
	};
}

// Delete every stats key matching a glob (throttle slots, tombstones). SCAN, not
// KEYS, so it never blocks the shared Redis thread on a big keyspace; UNLINK frees
// the keys off-thread.
async function deleteStatsKeysByPattern(
	redis: ReturnType<typeof useRedis>,
	pattern: string,
): Promise<void> {
	let cursor = '0';

	do {
		const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
		cursor = next;

		if (keys.length > 0) {
			await redis.unlink(...keys);
		}
	} while (cursor !== '0');
}

// Drop all gathered telemetry — the fast way to reclaim space after autokill.
export async function truncateCacheEvents(): Promise<void> {
	// The stream goes before the tables, or a drain reading it while they empty
	// writes what it read once they are. The time is stamped after the stream,
	// so a drain that read a batch before the DEL sees it moved and drops the
	// batch, and every namespace drops the events it emitted before it.
	if (redisConfigAvailable()) {
		await useRedis().del(streamKey());
		await useRedis().set(truncatedAtKey(), String(Date.now()));
	}

	const db = getDatabase();
	await db('directus_cache_stats_events').truncate();
	await db('directus_cache_stats_descriptors').truncate();
	await db('directus_cache_stats_anomalies').truncate();
	// Purges are telemetry of the same class, so they go with it. Left behind,
	// they would count against entries whose own history was just cleared —
	// purges without hits, on a window that reports no traffic at all.
	await db('directus_cache_stats_purges').truncate();
	await db('directus_cache_stats_scoped_purge_pins').truncate();
	await db('directus_cache_stats_scoped_entry_pins').truncate();

	// Full reset: also drop the Redis transients tied to those rows — else a held
	// throttle slot suppresses the next sample.
	if (!redisConfigAvailable()) {
		return;
	}

	const redis = useRedis();
	await deleteStatsKeysByPattern(redis, `${statsNamespace()}:anom:*`);
	await deleteStatsKeysByPattern(redis, `${statsNamespace()}:tomb:*`);
}

/** The columns an account is named by, of every user the entries list */
type EntryAccountRows = {
	emails: Pick<StoredUserEmail, NamingKey | 'address' | 'contact'>[];
	identities: Pick<UserIdentity, NamingKey | 'kind' | 'value'>[];
};

type NamingKey = 'id' | 'user' | 'date_created';

async function fetchEntryAccountRows(
	db: Knex,
	entryRows: Record<string, unknown>[],
): Promise<EntryAccountRows> {
	const userIds = entryRows
		.map((row) => row['user_id'] as string | null)
		.filter((userId) => userId !== null && userId !== '');

	if (userIds.length === 0) {
		return { emails: [], identities: [] };
	}

	const listedUserIds = [...new Set(userIds)];

	return {
		emails: await db(EMAILS_COLLECTION)
			.whereIn('user', listedUserIds)
			.select('id', 'user', 'address', 'contact', 'date_created'),
		identities: await db(IDENTITIES_COLLECTION)
			.whereIn('user', listedUserIds)
			.select('id', 'user', 'kind', 'value', 'date_created'),
	};
}

/**
 * Point 30 B: a logged-in fill is labelled by `userName`, never as public.
 */
function toCacheEntryUser(
	userId: string,
	row: Record<string, unknown>,
	accountRows: EntryAccountRows,
): { id: string; email: string | null; name: string } {
	const userEmails = accountRows.emails.filter(({ user }) => user === userId);

	return {
		id: userId,
		email: findContactEmail(userEmails),
		name: userName({
			first_name: (row['user_first_name'] as string | null) ?? null,
			last_name: (row['user_last_name'] as string | null) ?? null,
			emails: userEmails,
			identities: accountRows.identities.filter(({ user }) => {
				return user === userId;
			}),
		}),
	};
}
