import { EventEmitter } from 'node:events';
import { beforeEach, expect, test, vi } from 'vitest';
import { useCache } from '../cache.js';
import { runningReads } from '../running-reads.js';
import { withCache } from './with-cache.js';

vi.mock('../cache.js', () => {
	const cacheStore = {
		get: vi.fn(),
		getWithGeneration: vi.fn(),
		setUnlessCleared: vi.fn(),
	};

	return { useCache: () => cacheStore };
});

beforeEach(() => {
	vi.mocked(useCache().get).mockReset();

	vi.mocked(useCache().getWithGeneration)
		.mockReset()
		.mockResolvedValue({ found: false, generation: 0 });

	vi.mocked(useCache().setUnlessCleared)
		.mockReset()
		.mockResolvedValue(true);
});

test('two concurrent calls on one key run the handler once', async () => {
	const cachedHandler = vi.fn(async (_options: object) => ['row']);
	const cachedRead = withCache('rows', cachedHandler);

	const readResults = await Promise.all([
		cachedRead({ policies: ['a'] }),
		cachedRead({ policies: ['a'] }),
	]);

	expect(readResults).toEqual([['row'], ['row']]);
	expect(cachedHandler).toHaveBeenCalledTimes(1);
});

test('two concurrent calls on two keys run the handler twice', async () => {
	const cachedHandler = vi.fn(async (_options: object) => ['row']);
	const cachedRead = withCache('rows', cachedHandler);

	await Promise.all([
		cachedRead({ policies: ['a'] }),
		cachedRead({ policies: ['b'] }),
	]);

	expect(cachedHandler).toHaveBeenCalledTimes(2);
});

test('a call made after a read ended reads the cache again', async () => {
	const cachedHandler = vi.fn(async (_options: object) => ['row']);
	const cachedRead = withCache('rows', cachedHandler);

	await cachedRead({ policies: ['a'] });

	vi.mocked(useCache().getWithGeneration).mockResolvedValueOnce({
		found: true,
		value: ['cached row'],
	});

	await expect(cachedRead({ policies: ['a'] })).resolves.toEqual([
		'cached row',
	]);

	expect(cachedHandler).toHaveBeenCalledTimes(1);
});

test('a call waiting on a failed read reads on its own', async () => {
	const cachedHandler = vi.fn()
		.mockRejectedValueOnce(new Error('read failed'))
		.mockResolvedValueOnce(['row']);

	const cachedRead = withCache('rows', cachedHandler);

	const readResults = await Promise.allSettled([
		cachedRead({ policies: ['a'] }),
		cachedRead({ policies: ['a'] }),
	]);

	expect(readResults).toEqual([
		{ status: 'rejected', reason: new Error('read failed') },
		{ status: 'fulfilled', value: ['row'] },
	]);

	expect(cachedHandler).toHaveBeenCalledTimes(2);
});

test('a changed result does not reach the other caller', async () => {
	const cachedHandler = vi.fn(async (_options: object) => {
		return { admin: false, connections: [] as string[] };
	});

	const cachedRead = withCache('access', cachedHandler);

	const [firstAccess, secondAccess] = await Promise.all([
		cachedRead({ roles: ['a'] }),
		cachedRead({ roles: ['a'] }),
	]);

	firstAccess.admin = true;
	firstAccess.connections.push('main');

	expect(secondAccess).toEqual({ admin: false, connections: [] });
});

test('a call made after the running reads were cleared queries again', async () => {
	const finishReads: ((rows: string[]) => void)[] = [];

	const cachedHandler = vi.fn((_options: object) => {
		return new Promise<string[]>((resolve) => {
			finishReads.push(resolve);
		});
	});

	const cachedRead = withCache('rows', cachedHandler);

	const staleRead = cachedRead({ policies: ['a'] });
	runningReads.clear();
	const freshRead = cachedRead({ policies: ['a'] });

	await vi.waitUntil(() => cachedHandler.mock.calls.length === 2);
	finishReads[0]!(['stale row']);
	await expect(staleRead).resolves.toEqual(['stale row']);

	const joiningRead = cachedRead({ policies: ['a'] });
	finishReads[1]!(['fresh row']);

	await expect(Promise.all([freshRead, joiningRead])).resolves.toEqual([
		['fresh row'],
		['fresh row'],
	]);

	expect(cachedHandler).toHaveBeenCalledTimes(2);
});

test('a read stores its result under the generation read before it', async () => {
	vi.mocked(useCache().getWithGeneration).mockResolvedValue({
		found: false,
		generation: 3,
	});

	const cachedHandler = vi.fn(async (_options: object) => ['row']);

	await withCache('rows', cachedHandler)({ policies: ['a'] });

	expect(useCache().setUnlessCleared).toHaveBeenCalledWith(
		expect.stringMatching(/^rows-/),
		['row'],
		3,
	);

	// A clear landing between the handler and the generation read would let
	// the stale result through: the generation has to come first.
	expect(
		vi.mocked(useCache().getWithGeneration).mock.invocationCallOrder[0],
	).toBeLessThan(cachedHandler.mock.invocationCallOrder[0]!);
});

test('a miss reads the value and its generation in one call', async () => {
	await withCache('rows', async (_options: object) => ['row'])({
		policies: ['a'],
	});

	expect(useCache().getWithGeneration).toHaveBeenCalledOnce();
	expect(useCache().get).not.toHaveBeenCalled();
});

test('a call waiting on a read a clear crossed reads on its own', async () => {
	vi.mocked(useCache().setUnlessCleared)
		.mockResolvedValueOnce(false)
		.mockResolvedValueOnce(true);

	const cachedHandler = vi.fn()
		.mockResolvedValueOnce(['stale row'])
		.mockResolvedValueOnce(['fresh row']);

	const cachedRead = withCache('rows', cachedHandler);

	await expect(Promise.all([
		cachedRead({ policies: ['a'] }),
		cachedRead({ policies: ['a'] }),
	])).resolves.toEqual([
		['stale row'],
		['fresh row'],
	]);

	expect(cachedHandler).toHaveBeenCalledTimes(2);
});

test('a read fails when the cache cannot store its result', async () => {
	vi.mocked(useCache().setUnlessCleared).mockRejectedValue(
		new Error('Connection is closed.'),
	);

	await expect(
		withCache('rows', async (_options: object) => ['row'])({ policies: ['a'] }),
	).rejects.toEqual(
		new Error('Connection is closed.'),
	);
});

// A read on the caller's transaction may hold rows a rollback removes, and a
// warm entry would hide the transaction's own writes.
test.each<[string, unknown]>([
	[
		'a transaction',
		Object.assign(() => {}, { isTransaction: true, on: vi.fn() }),
	],
	[
		'a context on a transaction',
		{ knex: Object.assign(() => {}, { isTransaction: true, on: vi.fn() }) },
	],
])('a read on %s neither reads nor stores an entry', async (
	_knexName,
	knexOrContext,
) => {
	const cachedHandler = vi.fn(async (_options: object, _knex: unknown) => {
		return ['row'];
	});

	const cachedRead = withCache('rows', cachedHandler);

	const readResults = await Promise.all([
		cachedRead({ policies: ['a'] }, knexOrContext),
		cachedRead({ policies: ['a'] }, knexOrContext),
	]);

	expect(readResults).toEqual([['row'], ['row']]);
	expect(cachedHandler).toHaveBeenCalledTimes(1);
	expect(useCache().getWithGeneration).not.toHaveBeenCalled();
	expect(useCache().setUnlessCleared).not.toHaveBeenCalled();
});

test('a read on a transaction gets the picked options', async () => {
	const transactionKnex = Object.assign(() => {}, {
		isTransaction: true,
		on: vi.fn(),
	});

	const cachedHandler = vi.fn(async (_options: object, _knex: unknown) => {
		return ['row'];
	});

	const cachedRead = withCache(
		'rows',
		cachedHandler,
		({ policies }: { policies: string[]; user?: string }) => ({ policies }),
	);

	await cachedRead({ policies: ['a'], user: 'user-1' }, transactionKnex);

	expect(cachedHandler).toHaveBeenCalledWith(
		{ policies: ['a'] },
		transactionKnex,
	);
});

test('a read on a knex outside a transaction is cached', async () => {
	const cachedHandler = vi.fn(async (_options: object, _knex: unknown) => {
		return ['row'];
	});

	const cachedRead = withCache('rows', cachedHandler);

	await cachedRead(
		{ policies: ['a'] },
		{ knex: Object.assign(() => {}, { isTransaction: false }) },
	);

	expect(useCache().setUnlessCleared).toHaveBeenCalledWith(
		expect.stringMatching(/^rows-/),
		['row'],
		0,
	);
});

test('two reads on one transaction read once', async () => {
	const transactionKnex = Object.assign(() => {}, {
		isTransaction: true,
		on: vi.fn(),
	});

	const cachedHandler = vi.fn(async (_options: object, _knex: unknown) => {
		return ['row'];
	});

	const cachedRead = withCache('rows', cachedHandler);

	await cachedRead({ policies: ['a'] }, transactionKnex);

	await expect(
		cachedRead({ policies: ['a'] }, transactionKnex),
	).resolves.toEqual(['row']);

	expect(cachedHandler).toHaveBeenCalledTimes(1);
});

test('two transactions read on their own', async () => {
	const cachedHandler = vi.fn(async (_options: object, _knex: unknown) => {
		return ['row'];
	});

	const cachedRead = withCache('rows', cachedHandler);

	await cachedRead(
		{ policies: ['a'] },
		Object.assign(() => {}, { isTransaction: true, on: vi.fn() }),
	);

	await cachedRead(
		{ policies: ['a'] },
		Object.assign(() => {}, { isTransaction: true, on: vi.fn() }),
	);

	expect(cachedHandler).toHaveBeenCalledTimes(2);
});

test('a savepoint reads what its transaction read', async () => {
	const transactionKnex = Object.assign(() => {}, {
		isTransaction: true,
		on: vi.fn(),
	});

	const cachedHandler = vi.fn(async (_options: object, _knex: unknown) => {
		return ['row'];
	});

	const cachedRead = withCache('rows', cachedHandler);

	await cachedRead({ policies: ['a'] }, transactionKnex);

	await cachedRead(
		{ policies: ['a'] },
		Object.assign(() => {}, {
			isTransaction: true,
			parentTransaction: transactionKnex,
		}),
	);

	expect(cachedHandler).toHaveBeenCalledTimes(1);
});

// Each statement, a service's or a raw knex one, is a `query` event of the
// transaction before it runs.
test.each([
	'insert into "directus_access" ("id", "user") values (?, ?)',
	'update "directus_policies" set "admin_access" = ?',
	'delete from "public"."directus_permissions" where "id" = ?',
	'ROLLBACK TO SAVEPOINT trx2',
])('a transaction reads again after %s', async (statementSql) => {
	const queryEvents = new EventEmitter();

	const transactionKnex = Object.assign(() => {}, {
		isTransaction: true,
		on: queryEvents.on.bind(queryEvents),
	});

	const cachedHandler = vi.fn(async (_options: object, _knex: unknown) => {
		return ['row'];
	});

	const cachedRead = withCache('rows', cachedHandler);

	await cachedRead({ policies: ['a'] }, transactionKnex);
	queryEvents.emit('query', { sql: statementSql });
	await cachedRead({ policies: ['a'] }, transactionKnex);

	expect(cachedHandler).toHaveBeenCalledTimes(2);
});

test.each([
	'select "id" from "directus_access" where "user" = ?',
	'insert into "articles" ("title") values (?)',
])('a transaction keeps its reads after %s', async (statementSql) => {
	const queryEvents = new EventEmitter();

	const transactionKnex = Object.assign(() => {}, {
		isTransaction: true,
		on: queryEvents.on.bind(queryEvents),
	});

	const cachedHandler = vi.fn(async (_options: object, _knex: unknown) => {
		return ['row'];
	});

	const cachedRead = withCache('rows', cachedHandler);

	await cachedRead({ policies: ['a'] }, transactionKnex);
	queryEvents.emit('query', { sql: statementSql });
	await cachedRead({ policies: ['a'] }, transactionKnex);

	expect(cachedHandler).toHaveBeenCalledTimes(1);
});

test('a failed read on a transaction is read again', async () => {
	const transactionKnex = Object.assign(() => {}, {
		isTransaction: true,
		on: vi.fn(),
	});

	const cachedHandler = vi.fn()
		.mockRejectedValueOnce(new Error('read failed'))
		.mockResolvedValueOnce(['row']);

	const cachedRead = withCache('rows', cachedHandler);

	await expect(
		cachedRead({ policies: ['a'] }, transactionKnex),
	).rejects.toEqual(new Error('read failed'));

	await expect(
		cachedRead({ policies: ['a'] }, transactionKnex),
	).resolves.toEqual(['row']);
});
