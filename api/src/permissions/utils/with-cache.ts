import { getSimpleHash } from '@directus/utils';
import type { Knex } from 'knex';
import { useCache } from '../cache.js';
import { runningReads } from '../running-reads.js';

type TransactionRead = Promise<unknown>;

// The reads of one transaction, by cache key, gone with the transaction.
const transactionReadsOf = new WeakMap<
	Knex.Transaction,
	Map<string, TransactionRead>
>();

// A statement naming one of these tables, other than a select, may change
// what a permissions read answers; a savepoint rollback may undo such a write.
const PERMISSION_TABLES_PATTERN
	= /directus_(?:access|policies|permissions|roles|users)\b/i;

/**
 * The `pick` parameter can be used to stabilize cache keys, by only using a subset of the available parameters and
 * ensuring key order.
 *
 * If the `pick` function is provided, we pass the picked result to the handler, in order for TypeScript to ensure that
 * the function only relies on the parameters that are used for generating the cache key.
 *
 * @NOTE only uses the first parameter for memoization
 */
export function withCache<F extends (arg0: Arg0, ...args: any[]) => R, R, Arg0 = Parameters<F>[0]>(
	namespace: string,
	handler: F,
	prepareArg?: (arg0: Arg0) => Arg0,
) {
	const cache = useCache();

	// `isCurrent` is false when a clear came during the handler: the result may
	// hold what that clear removed, so it is neither stored nor shared. The
	// generation comes back with the miss, in the same round trip.
	const readThrough = async (key: string, arg0: Arg0, args: any[]) => {
		const cached = await cache.getWithGeneration<R>(key);

		if (cached.found) {
			return { result: cached.value, isCurrent: true };
		}

		const result = await handler(arg0, ...args);

		return {
			result,
			isCurrent: await cache.setUnlessCleared(key, result, cached.generation),
		};
	};

	// A call made while another one in this process reads the same key waits
	// for that read instead of querying a second time; a peer process still
	// queries on its own. Each caller gets its own copy, as a cache read does:
	// a caller changing its result must not change another's.
	return (async (arg0: Arg0, ...args: any[]) => {
		if (prepareArg) {
			arg0 = prepareArg(arg0);
		}

		const key = `${namespace}-${getSimpleHash(JSON.stringify(arg0))}`;
		const callerTransaction = transactionOf(args[0]);

		// A read on the caller's transaction sees rows no commit gave yet, and a
		// warm entry misses them: it neither reads, stores nor shares an entry,
		// and is kept for the transaction until it writes a permission table.
		if (callerTransaction) {
			const transactionReads = transactionReadsFor(callerTransaction);
			let transactionRead = transactionReads.get(key);

			if (!transactionRead) {
				transactionRead = Promise.resolve(handler(arg0, ...args));
				transactionReads.set(key, transactionRead);

				transactionRead.catch(() => {
					if (transactionReads.get(key) === transactionRead) {
						transactionReads.delete(key);
					}
				});
			}

			return structuredClone(await transactionRead) as R;
		}

		const runningRead = runningReads.get(key) as
			| Promise<{ result: R; isCurrent: boolean }>
			| undefined;

		// The read runs on the first caller's context, which can be a transaction
		// that already failed: that error is the first caller's, so read anew.
		if (runningRead) {
			try {
				const { result, isCurrent } = await runningRead;

				if (isCurrent) {
					return structuredClone(result);
				}
			}
			catch {
				// read anew below
			}

			return (await readThrough(key, arg0, args)).result;
		}

		const keyRead = readThrough(key, arg0, args);
		runningReads.set(key, keyRead);

		try {
			return structuredClone((await keyRead).result);
		}
		finally {
			// A clear made during this read may have let a newer one take the key.
			if (runningReads.get(key) === keyRead) {
				runningReads.delete(key);
			}
		}
	}) as F;
}

// Every handler takes the knex it reads through second, as is (a knex) or in
// its context (`{ knex }`). A savepoint answers its outermost transaction,
// whose `query` event also reports the savepoint's statements.
function transactionOf(knexOrContext: unknown): Knex.Transaction | null {
	const callerKnex = typeof knexOrContext === 'function'
		? knexOrContext as Knex
		: (knexOrContext as { knex?: Knex } | undefined)?.knex;

	if (callerKnex?.isTransaction !== true) {
		return null;
	}

	let outermostTrx = callerKnex as Knex.Transaction;

	while (outermostTrx.parentTransaction) {
		outermostTrx = outermostTrx.parentTransaction;
	}

	return outermostTrx;
}

// Every statement on the transaction, a service's or a raw knex one, comes
// through its `query` event before it runs.
function transactionReadsFor(
	trx: Knex.Transaction,
): Map<string, TransactionRead> {
	const transactionReads = transactionReadsOf.get(trx);

	if (transactionReads) {
		return transactionReads;
	}

	const freshReads = new Map<string, TransactionRead>();
	transactionReadsOf.set(trx, freshReads);

	trx.on('query', ({ sql }: { sql?: string }) => {
		if (changesPermissionReads(sql ?? '')) {
			transactionReadsOf.get(trx)?.clear();
		}
	});

	return freshReads;
}

function changesPermissionReads(sql: string): boolean {
	if (/^\s*rollback\b/i.test(sql)) {
		return true;
	}

	return !/^\s*select\b/i.test(sql) && PERMISSION_TABLES_PATTERN.test(sql);
}
