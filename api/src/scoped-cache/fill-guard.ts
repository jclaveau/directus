import { useEnv } from '@directus/env';
import {
	useLogger,
} from '../logger/index.js';
import type { ScopedCacheFingerprint } from '@directus/types';
import {
	scopedCacheIndexStoreAvailable,
	scopedCachePurgeEnabled,
} from './config.js';
import { useScopedCacheStore } from './store.js';
import { getMilliseconds } from '../utils/get-milliseconds.js';
import { earlierScopedCacheEpoch } from './pins.js';
import { cacheEnabled } from '../cache-settings.js';
import { scopedCacheEpochKey } from './redis-store.js';

const env = useEnv();

/**
 * The purge counters a read took before its query, by collection. `*` is the
 * wholesale entry, and its presence is what says the counters were read at all.
 */
export type ScopedCacheEpochs = Record<string, string | null>;

/**
 * The entry a reading carries when it skipped the counters because this node
 * was not serving. A fill from it has no counter to compare a purge against, so
 * `respond` refuses it when serving came back on before the read answered.
 */
export const SERVING_OFF_EPOCH = '*serving-off';

/** Whether a reading was skipped because this node was not serving. */
export function readWhileServingOff(
	epochsBeforeQuery: ScopedCacheEpochs | undefined,
): boolean {
	return epochsBeforeQuery !== undefined && SERVING_OFF_EPOCH in epochsBeforeQuery;
}

/**
 * How long a purge counter is held. Long enough that no read outlives its own
 * before-query reading, short enough that a collection nobody writes to stops
 * holding a key.
 *
 * A value that is not a positive duration falls back to the default: `EXPIRE`
 * with `0` or less deletes the counter on the command that bumps it, and every
 * fill racing that purge would read no counter on both sides and be kept.
 *
 * A positive duration below five minutes is raised to five minutes: a counter
 * that expires while a read is between its two readings is recreated only by a
 * purge, so a shorter hold would drop the counter under a slow read and keep a
 * fill that raced a purge before the expiry.
 */
export function scopedCacheEpochTtlSeconds(): number {
	const defaultTtlMilliseconds = 24 * 60 * 60 * 1000;

	const ttlMilliseconds = getMilliseconds(
		env['CACHE_SCOPED_EPOCH_TTL'],
		defaultTtlMilliseconds,
	);

	if (!Number.isFinite(ttlMilliseconds) || ttlMilliseconds <= 0) {
		return defaultTtlMilliseconds / 1000;
	}

	return Math.max(Math.ceil(ttlMilliseconds / 1000), 5 * 60);
}

/**
 * Read the purge counters of the collections a read depends on.
 *
 * A read's fingerprints reach the index only in `respond`, long after the rows
 * were fetched: a purge landing in between finds nothing to drop, and the fill then
 * stores rows it already superseded — stale for the whole TTL, and (its index
 * members having just been deleted) unreachable to every later purge. Comparing the
 * counter read before the query against the one at fill time is what closes that
 * window.
 */
export async function readScopedCacheEpochs(
	collections: Iterable<string>,
): Promise<ScopedCacheEpochs> {
	// Every read pays this round trip, so it is skipped while nothing is filled,
	// and the reading says so, whatever the purge mode.
	if (!cacheEnabled()) {
		return { [SERVING_OFF_EPOCH]: null };
	}

	if (!scopedCachePurgeEnabled()) {
		return {};
	}

	// `*` rides along so a wholesale flush invalidates an in-flight read too.
	const names = [...new Set([...collections, '*'])];

	// A read that cannot reach the counters still has to answer. Reading nothing
	// leaves the fill unguarded, exactly as it is with no store at all — the same
	// trade the response cache makes everywhere else.
	const values = await useScopedCacheStore()
		.readPurgeEpochs(names.map(scopedCacheEpochKey));

	// Nothing, rather than a counter reading of `null` per collection: `*` is what
	// says the counters were read at all, and filling it in from a read that never
	// happened would report the guard as running over collections nothing was read
	// for.
	if (values === null) {
		return {};
	}

	return Object.fromEntries(
		names.map((name, index) => [name, values[index] ?? null]),
	);
}

/**
 * Bump the counters of the collections a purge just dropped entries for. Expiring,
 * so a collection nothing writes to stops costing a key. A counter that expired
 * between a read's two readings comes back only through a purge, and the store
 * recreates it at a value it never held, so the read compares unequal and evicts.
 */
export async function bumpScopedCacheEpochs(
	collections: Iterable<string>,
): Promise<void> {
	if (!scopedCachePurgeEnabled()) {
		return;
	}

	await bumpScopedCacheEpochsInEveryMode(collections);
}

/**
 * `bumpScopedCacheEpochs` whatever the purge mode, for a drop of the index: the
 * flush command drops it in every mode, and a node still purging scoped — the
 * mode is per process — keeps filing into the index it is cutting.
 */
export async function bumpScopedCacheEpochsInEveryMode(
	collections: Iterable<string>,
): Promise<void> {
	const names = [...new Set(collections)];

	if (names.length === 0) {
		return;
	}

	// Best effort, and the whole of it: this runs BEFORE the sweep, so letting a
	// client that cannot take the command through would abort the purge itself —
	// trading every entry it was about to drop for the one racing fill the counter
	// would have refused.
	try {
		// Best effort is not the same as unobserved. The store throws on a counter it
		// could not move — maxmemory with noeviction, a WRONGTYPE — and a purge then
		// sweeps with that counter unmoved, so a fill racing it compares equal and
		// stores rows the purge already superseded. Nothing here can stop the sweep,
		// but a guard that silently stopped guarding must not also be silent.
		await useScopedCacheStore().bumpPurgeEpochs(
			names.map(scopedCacheEpochKey),
			scopedCacheEpochTtlSeconds(),
		);
	}
	catch (error: any) {
		// See above: the sweep behind this is what makes the cache correct.
		useLogger().warn(
			error,
			`[scoped-cache] purge counters not bumped, fills racing this purge are `
			+ `unguarded: ${error}`,
		);
	}
}

// Moved by this node's own response Keyv: see `cache.ts`.
let localResponseCacheClears = 0;

export function countLocalResponseCacheClear(): void {
	localResponseCacheClears++;
}

/** Whether the nodes share the response cache, and so its clear counter. */
function responseCacheShared(): boolean {
	return env['CACHE_STORE'] === 'redis' && scopedCacheIndexStoreAvailable();
}

/**
 * Move the response cache's clear counter, in every purge mode: `*` on Redis. A
 * memory store counts its own clears.
 */
export async function bumpResponseCacheClears(): Promise<void> {
	if (responseCacheShared()) {
		await bumpScopedCacheEpochsInEveryMode(['*']);
	}
}

/**
 * The response cache's clear counter, `null` where none is held yet and
 * `undefined` when Redis can't be read.
 */
export async function readResponseCacheClears(): Promise<string | null | undefined> {
	if (!responseCacheShared()) {
		return String(localResponseCacheClears);
	}

	const clearCounts = await useScopedCacheStore()
		.readPurgeEpochs([scopedCacheEpochKey('*')]);

	return clearCounts === null
		? undefined
		: clearCounts[0] ?? null;
}

/**
 * Fold in the counters the hook declarations carry, keeping the read's OWN
 * before-query reading wherever it has one.
 *
 * Not the rule the hook declarations use to merge two DECLARED counters, and it
 * does not need to be: the read's own value was read before its query, so it is
 * earlier than anything a hook could hand over, with no comparison required. A
 * collection that reading never named has no such guarantee, which is why the
 * hook's value is taken there and compared where two of them meet.
 */
export function foldScopedCacheEpochsFromHookDeclarations(
	epochsBeforeQuery: ScopedCacheEpochs,
	fromHookDeclarations: ScopedCacheEpochs,
): ScopedCacheEpochs {
	const folded = { ...epochsBeforeQuery };

	for (const [collection, epoch] of Object.entries(fromHookDeclarations)) {
		if (collection in folded === false) {
			folded[collection] = epoch;
		}
	}

	return folded;
}

/**
 * Merge the before-query readings of two reads whose results become ONE cached
 * entry — the roots of a GraphQL query, say. The EARLIER reading wins per
 * collection: a root reading `E+1` where another read `E` means a purge landed
 * between them, and only the earlier value makes the post-fill comparison notice.
 */
export function mergeScopedCacheEpochs(
	into: ScopedCacheEpochs,
	from: ScopedCacheEpochs,
): void {
	for (const [collection, epoch] of Object.entries(from)) {
		into[collection] = collection in into
			? earlierScopedCacheEpoch(into[collection], epoch)
			: epoch;
	}
}

/**
 * The two readings one response may carry, folded into one — `undefined` when it
 * carries neither, which is how the guard tells an unguarded read from a guarded
 * one that read nothing.
 */
export function mergedScopedCacheEpochs(
	...epochsPerRead: Array<ScopedCacheEpochs | undefined>
): ScopedCacheEpochs | undefined {
	const taken = epochsPerRead.filter((epochs) => epochs !== undefined);

	if (taken.length === 0) {
		return undefined;
	}

	const merged: ScopedCacheEpochs = {};

	for (const epochs of taken) {
		mergeScopedCacheEpochs(merged, epochs);
	}

	return merged;
}

/**
 * The collections a response depends on that its before-query reading never
 * covered — so a purge of them landing mid-read passes the post-fill comparison
 * unnoticed, and the entry would be stored already stale under an index that purge
 * has swept.
 *
 * A read hook's `scopeTo` is how one gets there: it names any collection it likes,
 * and it runs after the reading was taken. There is no reading it late, since the
 * check needs a value from BEFORE the query — so the caller refuses the fill.
 *
 * `*` rides every reading, so its presence is what says the guard ran at all.
 * Without it (no redis, purging off, a read that opted out) nothing is guarded
 * anyway, and refusing the whole cache over that would be a far worse trade.
 */
export function scopedCacheCollectionsWithoutGuard(
	epochsBeforeQuery: ScopedCacheEpochs | undefined,
	fingerprints: readonly ScopedCacheFingerprint[],
): string[] {
	if (epochsBeforeQuery === undefined || '*' in epochsBeforeQuery === false) {
		return [];
	}

	const collections = fingerprints.map((fingerprint) => fingerprint.collection);

	return [...new Set(collections)].filter(
		(collection) => collection in epochsBeforeQuery === false,
	);
}

/**
 * The collection whose counter moved between a read's before-query reading and now,
 * or `undefined` when none did.
 *
 * Called AFTER the entry is written, which is the comparison that closes the
 * window: a purge that started after the pre-fill check either read the index
 * before this key was filed, or deleted the key between the value and its sidecar,
 * and either way the entry outlives it. A purge bumps the counters BEFORE it
 * sweeps, so re-reading them here catches every such interleaving.
 */
export async function scopedCacheSweptDuringFill(
	epochsBeforeQuery: ScopedCacheEpochs,
): Promise<string | undefined> {
	const epochsAfterFill =
		await readScopedCacheEpochs(Object.keys(epochsBeforeQuery));

	return Object.entries(epochsBeforeQuery).find(([collection, epoch]) => {
		return epochsAfterFill[collection] !== epoch;
	})?.[0];
}
