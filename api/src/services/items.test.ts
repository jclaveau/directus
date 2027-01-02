import {
	ForbiddenError,
	InvalidCredentialsError,
	InvalidForeignKeyError,
	InvalidPayloadError,
	InvalidQueryError,
	ItemNotFoundError,
	NotNullViolationError,
	RecordNotUniqueError,
} from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import {
	type AbstractServiceOptions,
	type CreateEntry,
	type ExtensionsServices,
	type Item,
	type MutationOptions,
	type PrimaryKey,
	type Query,
	type UpdateGroup,
	UserIntegrityCheckFlag,
} from '@directus/types';
import { mapCreateRows, mapUpdateRows, oneLine } from '@directus/utils';
import knex, { type Knex } from 'knex';
import { MockClient, Tracker, createTracker } from 'knex-mock-client';
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	expectTypeOf,
	it,
	type MockInstance,
	vi,
} from 'vitest';
import { CapabilitiesHelper } from '../database/helpers/capabilities/types.js';
import getDatabase, { getDatabaseClient } from '../database/index.js';
import {
	validateAccess,
} from '../permissions/modules/validate-access/validate-access.js';
import {
	AutoIncrementHelperPostgres,
} from '../database/helpers/sequence/dialects/postgres.js';
import emitter from '../emitter.js';
import { useLogger } from '../logger/index.js';
import {
	ItemScopedCacheService,
	flushResponseCache,
	purgeScopedCache,
	scopedCachePinKeys,
} from '../scoped-cache/index.js';
import {
	processPayload,
} from '../permissions/modules/process-payload/process-payload.js';
import { readMeta, withMeta } from '../utils/read-meta.js';
import { sanitizeQuery } from '../utils/sanitize-query.js';
import { transaction } from '../utils/transaction.js';
import { validateUserCountIntegrity } from '../utils/validate-user-count-integrity.js';
import { FilesService } from './files.js';
import { ItemsService } from './items.js';
import { TFAService } from './tfa.js';
import { UsersService } from './users.js';
import { VersionsService } from './versions.js';

// Mirrors scoped-cache-purge.test.ts: force auto-purge on so shouldClearCache() routes to a
// truthy cache, mock the database client to postgres, and stub the scoped-cache module so the
// real redis/bus never loads. These stubs let the system/uuid/singleton describes exercise pre-existing
// ItemsService branches (system-collection event names, uuid PKs, revisions, deleteByQuery,
// singletons) without a full system schema, and are inert for the Integration Tests.
// Hoisted so the hoisted `@directus/env` factory (and any eagerly-loaded module that calls
// useEnv() at import time) sees an initialized env.
const env = vi.hoisted<Record<string, any>>(() => {
	return {
		// `useEnv` merges defaults.ts, so the real one always carries this.
		AUTH_PROVIDERS: [],
		CACHE_AUTO_PURGE: true,
		CACHE_AUTO_PURGE_IGNORE_LIST: [],
		CACHE_NAMESPACE: 'scalabus',
		// `useEnv` merges defaults.ts, so the real one always carries this.
		CACHE_SCOPED_MAX_PINS_PER_COLLECTION: 250,
		CACHE_SCOPED_MAX_QUERY_CASES: 16,
		MAX_BATCH_MUTATION: 100000,
		// The Integration Tests' nested-relation path dynamically loads notifications -> mail, which
		// resolves this at import time.
		EMAIL_TEMPLATES_PATH: './templates',
	};
});

vi.mock('@directus/env', () => ({ useEnv: () => env }));

vi.mock('../../src/database/index', () => ({
	default: vi.fn(),
	getDatabaseForAccountability: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

vi.mock('../utils/validate-user-count-integrity.js');

vi.mock('../logger/index.js', () => {
	const logger = { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), trace: vi.fn() };

	return { useLogger: () => logger };
});

vi.mock('../cache.js', () => {
	return {
		getCache: () => {
			return { cache: { clear: vi.fn(), delete: vi.fn() } };
		},
		clearSystemCache: vi.fn(),
	};
});

// The owning modules, not the barrel: the collaborator imports its siblings
// directly, so a stand-in on the re-export would leave the real ones in its graph.
vi.mock('../scoped-cache/purge.js', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('../scoped-cache/purge.js')>()),
		purgeScopedCache: vi.fn(),
		flushResponseCache: vi.fn(),
	};
});

vi.mock('../scoped-cache/config.js', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('../scoped-cache/config.js')>()),
		scopedCachePurgeEnabled: () => {
			return true;
		},
	};
});

// Every batch of rows handed to the revision writer, so a test can assert
// which snapshot was filed under which item.
const revisionWrites = vi.hoisted<any[][]>(() => []);

// Every re-parenting of an existing revision, so a test can assert which revisions
// were filed under which root.
const revisionParentWrites = vi.hoisted<{ keys: any; data: any }[]>(() => []);

// The groups of each re-parenting call, one entry per call, so a test can assert
// how many updates linked them.
const revisionParentCalls = vi.hoisted<{ keys: any; data: any }[][]>(() => []);

// Revision ids run across the whole call rather than restarting per batch, so a
// nested write's revision cannot share an id with the root it is filed under —
// which is the only thing that makes that pairing assertable.
const revisionIds = vi.hoisted(() => ({ issued: 0 }));

// The revision path dynamically imports these; stub them so the activity/revision write loop
// (incl. the `snapshots && Array.isArray(snapshots)` ternary) runs without a full system schema.
vi.mock('./activity.js', () => {
	return {
		ActivityService: class {
			createMany = vi.fn(async (rows: any[]) => {
				return rows.map((_, i) => i + 1);
			});
		},
	};
});

vi.mock('./revisions.js', () => {
	return {
		RevisionsService: class {
			createMany = vi.fn(async (rows: any[]) => {
				revisionWrites.push(rows);
				return rows.map(() => ++revisionIds.issued);
			});

			updateMany = vi.fn(async (keys: any, data: any) => {
				revisionParentWrites.push({ keys, data });
				revisionParentCalls.push([{ keys, data }]);
				return [];
			});

			updateGroups = vi.fn(async (groups: { keys: any; data: any }[]) => {
				revisionParentWrites.push(...groups);
				revisionParentCalls.push(groups);
				return [];
			});
		},
	};
});

// Accountability paths call into the permissions layer; stub it so create/update with an
// accountability run their `processPayload` / `validateAccess` branches without real grants.
vi.mock('../permissions/modules/process-payload/process-payload.js', () => {
	return {
		processPayload: vi.fn(async ({ payload }: { payload: any }) => {
			return payload;
		}),
	};
});

vi.mock('../permissions/modules/validate-access/validate-access.js', () => {
	return {
		validateAccess: vi.fn(async () => {}),
	};
});

const schema = new SchemaBuilder()
	.collection('test', (c) => {
		c.field('id').id();
		c.field('name').string();
		c.field('children').o2m('children', 'parent_id');
	})
	.collection('children', (c) => {
		c.field('id').id();
		c.field('parent_id').m2o('test');
	})
	.build();

describe('Integration Tests', () => {
	let db: Knex;
	let tracker: Tracker;

	beforeAll(async () => {
		db = knex.default({ client: MockClient });
		tracker = createTracker(db);

		// PayloadService reaches for `get-service.js` lazily — a static import would be
		// a cycle — and that module pulls in every service. Whichever test first walks a
		// relational path pays the load-and-transform of that graph inside its own 5s
		// budget, which is what timed the o2m case out under CI load. Pay it here
		// instead, with a budget sized for module loading rather than for a test: 3.3s
		// on an idle box, over 10s when the run is contended.
		await import('../utils/get-service.js');
	}, 120_000);

	beforeEach(() => {
		tracker.on.any('test').response({});
		tracker.on.any('children').response([]);
	});

	afterEach(() => {
		tracker.reset();
		vi.restoreAllMocks();
		// A test writing its groups one by one runs off postgres, since this
		// MockClient has no dialect to compile their batch with.
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');
	});

	describe('Services / Items', () => {
		let service: ItemsService;

		beforeEach(() => {
			service = new ItemsService('test', {
				knex: db,
				schema,
			});
		});

		afterEach(() => {
			vi.clearAllMocks();
		});

		describe('readOne', () => {
			it('throws a ForbiddenError with a reason when the item is not found or not accessible', async () => {
				service.readByQuery = vi.fn(async () => {
					return withMeta([], { scopedCacheFingerprints: [] });
				});

				const error = await service.readOne(999).catch((err) => err);

				expect(error).toBeInstanceOf(ForbiddenError);

				expect(error.message).toBe('No result found for key 999 in test during items.readOne()');
			});

			it('tells an admin the key no row holds is not found', async () => {
				tracker.reset();
				tracker.on.select('test').response(undefined);

				const adminService = new ItemsService('test', {
					knex: db,
					schema,
					accountability: { admin: true } as any,
				});

				adminService.readByQuery = vi.fn(async () => {
					return withMeta([], { scopedCacheFingerprints: [] });
				});

				await expect(adminService.readOne(999)).rejects.toStrictEqual(
					new ItemNotFoundError({ collection: 'test', primaryKey: 999 }),
				);
			});

			it('keeps a row its own filter hides forbidden to an admin', async () => {
				tracker.reset();
				tracker.on.select('test').response({ id: 999 });

				const adminService = new ItemsService('test', {
					knex: db,
					schema,
					accountability: { admin: true } as any,
				});

				adminService.readByQuery = vi.fn(async () => {
					return withMeta([], { scopedCacheFingerprints: [] });
				});

				await expect(adminService.readOne(999)).rejects.toStrictEqual(
					new ForbiddenError({
						reason: 'No result found for key 999 in test during items.readOne()',
					}),
				);
			});
		});

		describe('updateOne and deleteOne of a key no row holds', () => {
			it('refuse an admin a key that is no integer before the lookup', async () => {
				tracker.reset();

				const adminService = new ItemsService('test', {
					knex: db,
					schema,
					accountability: { admin: true } as any,
				});

				await expect(
					adminService.updateOne('abc', { name: 'patched' }),
				).rejects.toStrictEqual(
					new InvalidPayloadError({
						reason: 'Primary key of test must be an integer instead of "abc"',
					}),
				);

				expect(tracker.history.all).toHaveLength(0);
			});

			it('leave anyone else to the permissions, without a lookup', async () => {
				service.updateMany = vi.fn(async () => [999]);
				service.deleteMany = vi.fn(async () => [999]);

				expect(await service.updateOne(999, { name: 'patched' })).toBe(999);
				expect(await service.deleteOne(999)).toBe(999);

				expect(tracker.history.all).toEqual([]);
			});
		});

		describe('createOne', () => {
			it('runs the create filter inside the mutation transaction', async () => {
				const createFilter = vi.fn((payload: unknown) => payload);

				emitter.onFilter('items.create', createFilter);

				try {
					await service.createOne({ name: 'Test' });

					expect(createFilter).toHaveBeenCalledWith(
						[{ data: { id: undefined, name: 'Test' } }],
						{
							collection: 'test',
							event: 'items.create',
							originalPayload: [{ data: { id: undefined, name: 'Test' } }],
						},
						expect.objectContaining({
							transaction: expect.objectContaining({ isTransaction: true }),
							database: expect.objectContaining({ isTransaction: true }),
						}),
					);
				}
				finally {
					emitter.offFilter('items.create', createFilter);
				}
			});

			it(oneLine`
				hands the created filter the written rows inside the mutation
				transaction
			`, async () => {
				tracker.on.insert('test').response([{ id: 7 }]);

				const createdFilter = vi.fn();

				emitter.onFilter('items.created', createdFilter);

				try {
					await service.createOne({ name: 'Test' });

					// The key 7 comes back from the insert: the filter runs after it.
					expect(createdFilter).toHaveBeenCalledWith(
						[{ id: 7, name: 'Test' }],
						{
							collection: 'test',
							event: 'items.created',
							keys: [7],
							originalPayload: [{ id: 7, name: 'Test' }],
						},
						expect.objectContaining({
							transaction: expect.objectContaining({ isTransaction: true }),
							database: expect.objectContaining({ isTransaction: true }),
						}),
					);
				}
				finally {
					emitter.offFilter('items.created', createdFilter);
				}
			});

			it('rolls the create back when a created filter throws', async () => {
				const refuseCreated = () => {
					throw new Error('refused by the created hook');
				};

				emitter.onFilter('items.created', refuseCreated);

				try {
					await expect(service.createOne({ name: 'Test' }))
						.rejects
						.toThrow(new Error('refused by the created hook'));

					expect(tracker.history.transactions).toMatchObject([{
						state: 'rolled back',
					}]);
				}
				finally {
					emitter.offFilter('items.created', refuseCreated);
				}
			});

			it('refuses a created filter answering other rows', async () => {
				const answerOtherRows = () => [{ name: 'other' }];

				emitter.onFilter('items.created', answerOtherRows);

				try {
					await expect(service.createOne({ name: 'Test' }))
						.rejects
						.toThrow(new InvalidPayloadError({
							reason: 'A "items.created" filter hook must return nothing: '
								+ 'the rows are already written',
						}));
				}
				finally {
					emitter.offFilter('items.created', answerOtherRows);
				}
			});

			it('refuses a created filter answering the rows it was handed', async () => {
				const answerHandedRows = (rows: unknown) => rows;

				emitter.onFilter('test.items.created', answerHandedRows);

				try {
					await expect(service.createOne({ name: 'Test' }))
						.rejects
						.toThrow(new InvalidPayloadError({
							reason: 'A "test.items.created" filter hook must return '
								+ 'nothing: the rows are already written',
						}));

					expect(tracker.history.transactions).toMatchObject([{
						state: 'rolled back',
					}]);
				}
				finally {
					emitter.offFilter('test.items.created', answerHandedRows);
				}
			});

			it('emits no created event when emitEvents is false', async () => {
				const createdFilter = vi.fn();

				emitter.onFilter('items.created', createdFilter);

				try {
					await service.createOne({ name: 'Test' }, { emitEvents: false });

					expect(createdFilter).not.toHaveBeenCalled();
				}
				finally {
					emitter.offFilter('items.created', createdFilter);
				}
			});

			it('should validate user count if requested', async () => {
				await service.createOne({}, { userIntegrityCheckFlags: UserIntegrityCheckFlag.All });

				expect(validateUserCountIntegrity).toHaveBeenCalled();
			});

			it('should short-circuit and return the key when a create filter returns a primary key', async () => {
				vi.spyOn(emitter, 'emitFilter').mockResolvedValue([{ key: 5 }]);

				const insert = vi.fn().mockReturnThis();

				const transactionSpy = vi.spyOn(db, 'transaction').mockImplementation(async (callback) => {
					return await callback({ ...db, insert } as any);
				});

				const result = await service.createOne({ name: 'Test' });

				expect(result).toBe(5);
				expect(insert).not.toHaveBeenCalled();

				transactionSpy.mockRestore();
			});

			it('should cancel the create and return null when a filter returns null and cancel is allowed', async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter').mockResolvedValue(null);

				const insert = vi.fn().mockReturnThis();

				const transactionSpy = vi.spyOn(db, 'transaction').mockImplementation(async (callback) => {
					return await callback({ ...db, insert } as any);
				});

				const result = await service.createOne({ name: 'Test' }, { allowFilterCancel: true });

				expect(result).toBeNull();
				expect(insert).not.toHaveBeenCalled();

				transactionSpy.mockRestore();
				filterSpy.mockRestore();
			});

			it('should throw when a filter returns null but cancel is not allowed', async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter').mockResolvedValue(null);

				const transactionSpy = vi.spyOn(db, 'transaction').mockImplementation(async (callback) => {
					return await callback({ ...db } as any);
				});

				await expect(service.createOne({ name: 'Test' })).rejects.toThrow(InvalidPayloadError);

				transactionSpy.mockRestore();
				filterSpy.mockRestore();
			});

			it('should create normally when a filter returns the payload (cancel allowed but not triggered)', async () => {
				// control: the cancel/take-over guards must only fire on null / a key, never on a payload
				const filterSpy = vi
					.spyOn(emitter, 'emitFilter')
					.mockImplementation(async (_event: any, payload: any) => payload);

				const mockReturning = vi.fn().mockResolvedValue([{ id: 1 }]);

				const mockQuery = {
					insert: vi.fn().mockReturnThis(),
					into: vi.fn().mockReturnThis(),
					returning: mockReturning,
				};

				const transactionSpy = vi
					.spyOn(db, 'transaction')
					.mockImplementation(async (callback) => callback({ ...db, ...mockQuery } as any));

				const result = await service.createOne({ name: 'Test' }, { allowFilterCancel: true });

				expect(mockQuery.insert).toHaveBeenCalled();
				expect(result).not.toBeNull();

				transactionSpy.mockRestore();
				filterSpy.mockRestore();
			});

			it('awaits async action handlers before resolving when awaitActionHooks is set', async () => {
				let actionCompleted = false;

				// Resolve on a macrotask: a fire-and-forget emitAction would let createOne
				// return before this runs, leaving actionCompleted false.
				const handler = () =>
					new Promise<void>((resolve) => {
						setTimeout(() => {
							actionCompleted = true;
							resolve();
						}, 0);
					});

				emitter.onAction('test.items.create', handler);

				try {
					await service.createOne({ name: 'Test' }, { awaitActionHooks: true });
					expect(actionCompleted).toBe(true);
				} finally {
					emitter.offAction('test.items.create', handler);
				}
			});

			it('awaits action handlers by default', async () => {
				let actionCompleted = false;

				const handler = () =>
					new Promise<void>((resolve) => {
						setTimeout(() => {
							actionCompleted = true;
							resolve();
						}, 0);
					});

				emitter.onAction('test.items.create', handler);

				try {
					await service.createOne({ name: 'Test' });
					// This fork awaits action hooks by default.
					expect(actionCompleted).toBe(true);
				} finally {
					emitter.offAction('test.items.create', handler);
				}
			});

			it('skips awaiting when awaitActionHooks is false', async () => {
				let actionCompleted = false;

				const handler = () => {
					return new Promise<void>((resolve) => {
						setTimeout(() => {
							actionCompleted = true;
							resolve();
						}, 0);
					});
				};

				emitter.onAction('test.items.create', handler);

				try {
					await service.createOne({ name: 'Test' }, { awaitActionHooks: false });
					expect(actionCompleted).toBe(false);
				}
				finally {
					emitter.offAction('test.items.create', handler);
				}
			});

			it('runs the scoped action events in parallel when awaited', async () => {
				let signalSecondStarted!: () => void;
				const secondStarted = new Promise<void>((resolve) => (signalSecondStarted = resolve));

				// The first handler only finishes once the second has started. Run sequentially
				// this deadlocks (the second never starts), so the test only passes when parallel.
				const firstHandler = () => secondStarted;

				const secondHandler = () => {
					signalSecondStarted();
				};

				emitter.onAction('items.create', firstHandler);
				emitter.onAction('test.items.create', secondHandler);

				try {
					await service.createOne({ name: 'Test' }, { awaitActionHooks: true });
				} finally {
					emitter.offAction('items.create', firstHandler);
					emitter.offAction('test.items.create', secondHandler);
				}
			});
		});

		describe('createMany', () => {
			// A schema without relations so the insert is the only query path under test.
			const batchSchema = new SchemaBuilder()
				.collection('test', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build();

			function batchService() {
				return new ItemsService('test', { knex: db, schema: batchSchema });
			}

			it('should validate user count if requested', async () => {
				await service.createMany([{}], { userIntegrityCheckFlags: UserIntegrityCheckFlag.All });

				expect(validateUserCountIntegrity).toHaveBeenCalled();
			});

			it('should keep cancelled creates as null to stay index-aligned with the input', async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter').mockResolvedValue(null);

				const result = await service.createMany([{ name: 'A' }, { name: 'B' }], { allowFilterCancel: true });

				expect(result).toEqual([null, null]);

				filterSpy.mockRestore();
			});

			it(oneLine`
				uses a single insert and maps the returned keys positionally when the
				dialect preserves RETURNING order
			`, async () => {
				// postgres preserves insert order in RETURNING -> the batch path is taken for >1 row
				vi.mocked(getDatabaseClient).mockReturnValue('postgres');

				const batchReturning = vi.fn().mockResolvedValue([{ id: 10 }, { id: 20 }]);
				const insert = vi.fn().mockReturnValue({ returning: batchReturning });
				const insertInto = vi.fn().mockReturnValue({ insert });

				const transactionSpy = vi
					.spyOn(db, 'transaction')
					.mockImplementation(async (callback) => {
						return callback(Object.assign(insertInto, db) as any);
					});

				const result = await batchService().createMany([{ name: 'a' }, { name: 'b' }]);

				expect(insertInto).toHaveBeenCalledExactlyOnceWith('test');

				expect(insert).toHaveBeenCalledExactlyOnceWith([
					{ name: 'a' },
					{ name: 'b' },
				]);

				expect(result).toEqual([10, 20]);

				transactionSpy.mockRestore();
			});

			it(oneLine`
				raises the sequence past the provided keys before a mixed batch is inserted
			`, async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('postgres');

				const raiseSpy = vi
					.spyOn(AutoIncrementHelperPostgres.prototype, 'raiseAutoIncrementSequence')
					.mockResolvedValue(undefined);

				const batchReturning = vi.fn().mockResolvedValue([{ id: 10 }, { id: 11 }]);
				const insert = vi.fn().mockReturnValue({ returning: batchReturning });
				const insertInto = vi.fn().mockReturnValue({ insert });
				// The end-of-transaction reset runs raw SQL the spread
				// transaction does not carry.
				const raw = vi.fn();

				const transactionSpy = vi
					.spyOn(db, 'transaction')
					.mockImplementation(async (callback) =>
						callback(Object.assign(insertInto, db, { raw }) as any));

				await batchService().createMany([{ id: 10, name: 'a' }, { name: 'b' }]);

				expect(raiseSpy).toHaveBeenCalledWith('test', 'id', 10);
				expect(insert).toHaveBeenCalledTimes(1);

				raiseSpy.mockRestore();
				transactionSpy.mockRestore();
			});

			it(oneLine`
				raises the sequence before a batch whose other row has a null key
			`, async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('postgres');

				const raiseSpy = vi
					.spyOn(AutoIncrementHelperPostgres.prototype, 'raiseAutoIncrementSequence')
					.mockResolvedValue(undefined);

				const batchReturning = vi.fn().mockResolvedValue([{ id: 10 }, { id: 11 }]);
				const insert = vi.fn().mockReturnValue({ returning: batchReturning });
				const insertInto = vi.fn().mockReturnValue({ insert });
				const raw = vi.fn();

				const transactionSpy = vi
					.spyOn(db, 'transaction')
					.mockImplementation(async (callback) =>
						callback(Object.assign(insertInto, db, { raw }) as any));

				await batchService().createMany([
					{ id: 10, name: 'a' },
					{ id: null, name: 'b' },
				]);

				expect(raiseSpy).toHaveBeenCalledWith('test', 'id', 10);

				raiseSpy.mockRestore();
				transactionSpy.mockRestore();
			});

			it('falls back to a per-row insert loop when the dialect does not preserve RETURNING order', async () => {
				// mysql has no order-preserving RETURNING -> each row is inserted individually
				vi.mocked(getDatabaseClient).mockReturnValue('mysql');

				const returning = vi
					.fn()
					.mockResolvedValueOnce([{ id: 1 }])
					.mockResolvedValueOnce([{ id: 2 }]);

				const into = vi.fn().mockReturnValue({ returning });
				const insert = vi.fn().mockReturnValue({ into });

				const transactionSpy = vi
					.spyOn(db, 'transaction')
					.mockImplementation(async (callback) => callback({ ...db, insert } as any));

				const result = await batchService().createMany([{ name: 'a' }, { name: 'b' }]);

				expect(insert).toHaveBeenCalledTimes(2);
				expect(result).toEqual([1, 2]);

				transactionSpy.mockRestore();
			});

			it('returns an empty array without opening a transaction for an empty input', async () => {
				const transactionSpy = vi.spyOn(db, 'transaction');

				const result = await batchService().createMany([]);

				expect(result).toEqual([]);
				expect(transactionSpy).not.toHaveBeenCalled();

				transactionSpy.mockRestore();
			});

			it(oneLine`
				throws when the insert returns fewer rows than prepared (positional
				mapping would be wrong)
			`, async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('postgres');

				// two rows in, only one key back -> the positional row->key mapping is unsafe
				const batchReturning = vi.fn().mockResolvedValue([{ id: 10 }]);
				const insert = vi.fn().mockReturnValue({ returning: batchReturning });
				const insertInto = vi.fn().mockReturnValue({ insert });

				const transactionSpy = vi
					.spyOn(db, 'transaction')
					.mockImplementation(async (callback) => {
						return callback(Object.assign(insertInto, db) as any);
					});

				await expect(batchService().createMany([{ name: 'a' }, { name: 'b' }])).rejects.toThrow(/expected 2/);

				transactionSpy.mockRestore();
			});

			it(oneLine`
				refuses sparse grouped entries carrying a property of their own
			`, async () => {
				const insertInto = vi.fn();

				vi
					.spyOn(db, 'transaction')
					.mockImplementation(async (callback) => {
						return callback(Object.assign(insertInto, db) as any);
					});

				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce(Object.assign(new Array(3), {
						0: { data: { name: 'a' } },
						2: { data: { name: 'c' } },
						extra: true,
					}));

				await expect(
					batchService().createMany([{ name: 'a' }, { name: 'b' }, { name: 'c' }]),
				).rejects.toThrow(InvalidPayloadError);

				expect(insertInto).not.toHaveBeenCalled();
			});

			it('refuses a grouped hook deleting a field off the entries', async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('postgres');

				const batchReturning = vi.fn().mockResolvedValue([{ id: 10 }, { id: 20 }]);
				const insert = vi.fn().mockReturnValue({ returning: batchReturning });
				const insertInto = vi.fn().mockReturnValue({ insert });

				const transactionSpy = vi
					.spyOn(db, 'transaction')
					.mockImplementation(async (callback) => {
						return callback(Object.assign(insertInto, db) as any);
					});

				const groupHook = (entries: any) => {
					delete entries.name;

					return entries;
				};

				emitter.onFilter('items.create', groupHook);

				try {
					await expect(
						batchService().createMany([{ name: 'a' }, { name: 'b' }]),
					).rejects.toMatchObject({
						message:
							'Invalid payload. A "items.create" filter hook must return '
							+ 'one { data } | { key } | { sameRowAs } | null per row it received, '
							+ 'a sameRowAs pointing at an earlier row; '
							+ 'a hook that handles one row maps them with mapCreateRows.',
					});

					expect(insertInto).not.toHaveBeenCalled();
				}
				finally {
					emitter.offFilter('items.create', groupHook);
					transactionSpy.mockRestore();
				}
			});

			it('refuses a grouped hook reading a field off the entries', async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('postgres');

				const batchReturning = vi.fn().mockResolvedValue([{ id: 10 }, { id: 20 }]);
				const insert = vi.fn().mockReturnValue({ returning: batchReturning });
				const insertInto = vi.fn().mockReturnValue({ insert });

				const transactionSpy = vi
					.spyOn(db, 'transaction')
					.mockImplementation(async (callback) => {
						return callback(Object.assign(insertInto, db) as any);
					});

				const groupHook = (entries: any) => {
					if (entries.name === 'a') {
						throw new Error('The name "a" is refused');
					}

					return entries;
				};

				emitter.onFilter('items.create', groupHook);

				try {
					await expect(
						batchService().createMany([{ name: 'a' }, { name: 'b' }]),
					).rejects.toMatchObject({
						message:
							'Invalid payload. A "items.create" filter hook must return '
							+ 'one { data } | { key } | { sameRowAs } | null per row it received, '
							+ 'a sameRowAs pointing at an earlier row; '
							+ 'a hook that handles one row maps them with mapCreateRows.',
					});

					expect(insertInto).not.toHaveBeenCalled();
				}
				finally {
					emitter.offFilter('items.create', groupHook);
					transactionSpy.mockRestore();
				}
			});

			it(oneLine`
				refuses, when asked, to give one existing child to two created rows
			`, async () => {
				await expect(service.createMany(
					[{ children: [7] }, { children: [7] }],
					{ refuseChildJoiningSeveralRows: true },
				))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: `"7" can't join more than one "test"`,
					}));
			});

			it(oneLine`
				gives, when asked, one existing child to a created row when a hook
				answers the other row naming it with a stored key
			`, async () => {
				tracker.on.insert('test').response([1]);

				const answerStored = async (entries: any) => {
					return [entries[0], { key: 9 }];
				};

				emitter.onFilter('test.items.create', answerStored);

				try {
					await expect(service.createMany(
						[
							{ children: { update: [{ id: 7 }] } },
							{ children: { update: [{ id: 7 }] } },
						],
						{ refuseChildJoiningSeveralRows: true },
					))
						.resolves
						.toEqual([1, 9]);
				}
				finally {
					emitter.offFilter('test.items.create', answerStored);
				}
			});
		});

		describe('updateBatch', () => {
			it(oneLine`
				writes the groups before one it can't prepare in one statement, then
				raises that group's error
			`, async () => {
				const daysSchema = new SchemaBuilder()
					.collection('test', (c) => {
						c.field('id').id();
						c.field('day').date();
					})
					.build();

				let batchUpdate: MockInstance | undefined;

				await expect(db.transaction(async (callerTrx) => {
					batchUpdate = vi.spyOn(callerTrx, 'batchUpdate')
						.mockResolvedValue([] as any);

					await new ItemsService('test', { knex: callerTrx, schema: daysSchema })
						.updateBatch([
							{ id: 1, day: '2026-11-02' },
							{ id: 2, day: 'not a date' },
						]);
				}))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: 'Invalid Date format in field "day"',
					}));

				expect(batchUpdate!.mock.calls).toEqual([[
					'test',
					[{ day: new Date(2026, 10, 2), id: 1 }],
					'id',
					{ mode: 'json' },
				]]);
			});

			it(oneLine`
				writes one by one the groups before one it can't prepare when the
				statement breaks a unique index, then raises that group's error
			`, async () => {
				const daysSchema = new SchemaBuilder()
					.collection('test', (c) => {
						c.field('id').id();
						c.field('day').date();
					})
					.build();

				let batchUpdate: MockInstance | undefined;

				await expect(db.transaction(async (callerTrx) => {
					batchUpdate = vi.spyOn(callerTrx, 'batchUpdate')
						.mockRejectedValue({ code: '23505' });

					await new ItemsService('test', { knex: callerTrx, schema: daysSchema })
						.updateBatch([
							{ id: 1, day: '2026-11-02' },
							{ id: 2, day: 'not a date' },
						]);
				}))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: 'Invalid Date format in field "day"',
					}));

				expect(batchUpdate).toHaveBeenCalledOnce();

				expect(tracker.history.all).toMatchObject([{
					method: 'update',
					sql: 'update "test" set "day" = ? where "id" in (?)',
					bindings: [new Date(2026, 10, 2), 1],
				}]);
			});

			it('should validate user count if requested', async () => {
				await service.updateBatch(
					[{ id: 1, name: 'test' }],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.All },
				);

				expect(validateUserCountIntegrity).toHaveBeenCalled();
			});

			it('should not validate user count when every row is a no-op', async () => {
				// `{ id: 1 }` carries nothing but the primary key, so nothing is written and
				// the user count cannot have moved.
				await service.updateBatch(
					[{ id: 1 }],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.All },
				);

				expect(validateUserCountIntegrity).not.toHaveBeenCalled();
			});

			it('returns the keys in the order the caller sent the rows', async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

				const keys = await service.updateBatch([
					{ id: 5, name: 'same' },
					{ id: 4, name: 'other' },
					{ id: 3, name: 'same' },
				]);

				expect(keys).toEqual([5, 4, 3]);
			});

			it(oneLine`
				returns a key for a row that writes nothing, alongside one that writes
			`, async () => {
				// `{ id: 1 }` carries only the primary key, so it is a no-op — but it is
				// still a row the caller asked to update, and the REST layer reads every
				// returned key back into the response body. Dropping it would silently
				// omit that item from a PATCH response.
				const keys = await service.updateBatch([
					{ id: 1 },
					{ id: 2, name: 'written' },
				]);

				expect(keys).toEqual([1, 2]);
			});

			it('returns every key when every row writes nothing', async () => {
				const keys = await service.updateBatch([{ id: 1 }, { id: 2 }]);

				expect(keys).toEqual([1, 2]);
				expect(tracker.history.all).toHaveLength(0);
			});

			it(oneLine`
				writes rows apart carrying the same change in the order sent
			`, async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

				// Row 1 may free a value row 2 takes, or row 2 one row 3 takes, so
				// writing rows 1 and 3 together would reorder the batch.
				const keys = await service.updateBatch([
					{ id: 1, name: 'same' },
					{ id: 2, name: 'other' },
					{ id: 3, name: 'same' },
				]);

				expect(keys).toEqual([1, 2, 3]);

				expect(tracker.history.all).toHaveLength(3);
				expect(tracker.history.all[0]!.bindings).toEqual(['same', 1]);
				expect(tracker.history.all[1]!.bindings).toEqual(['other', 2]);
				expect(tracker.history.all[2]!.bindings).toEqual(['same', 3]);
			});

			it(oneLine`
				writes rows carrying the same bigint change in one statement
			`, async () => {
				const keys = await service.updateBatch([
					{ id: 1, name: 10n },
					{ id: 2, name: 10n },
				]);

				expect(keys).toEqual([1, 2]);
				expect(tracker.history.all).toHaveLength(1);
				expect(tracker.history.all[0]!.bindings).toEqual([10n, 1, 2]);
			});

			it(oneLine`
				keeps the caller's order between two changes to the same row
			`, async () => {
				// Row 1's third change equals its first, but merging the two would
				// apply it before the second and leave 'second' as the stored value.
				await service.updateBatch([
					{ id: 1, name: 'first' },
					{ id: 1, name: 'second' },
					{ id: 1, name: 'first' },
				], { onRepeatedPk: 'lastWins' });

				expect(tracker.history.all).toHaveLength(3);
				expect(tracker.history.all[0]!.bindings).toEqual(['first', 1]);
				expect(tracker.history.all[1]!.bindings).toEqual(['second', 1]);
				expect(tracker.history.all[2]!.bindings).toEqual(['first', 1]);
			});

			it(oneLine`
				refuses a batch sending a row twice before any hook runs
			`, async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter');

				await expect(service.updateBatch([
					{ id: 1, name: 'first' },
					{ id: 2, name: 'other' },
					{ id: 1, name: 'second' },
				])).rejects.toMatchObject({
					message:
						'Invalid payload. Row 1 is sent more than once; send each row once.',
				});

				expect(filterSpy).not.toHaveBeenCalled();
				expect(tracker.history.all).toHaveLength(0);
			});

			it(oneLine`
				refuses a batch sending an integer row twice, once with a leading zero
			`, async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter');

				await expect(service.updateBatch([
					{ id: 1, name: 'first' },
					{ id: '01', name: 'second' },
				])).rejects.toMatchObject({
					message:
						'Invalid payload. Row 1 is sent more than once; send each row once.',
				});

				expect(filterSpy).not.toHaveBeenCalled();
				expect(tracker.history.all).toHaveLength(0);
			});

			it(oneLine`
				keeps a row a hook answers with its integer key with a leading zero
			`, async () => {
				vi.spyOn(emitter, 'emitFilter').mockResolvedValueOnce([{
					data: { name: 'after' },
					keys: ['01'],
				}]);

				const answeredKeys = await service.updateMany([1], { name: 'after' });

				expect(answeredKeys).toEqual([1]);
			});

			it(oneLine`
				names the option of a repeated row's last change to a caller who
				can pass it
			`, async () => {
				await expect(service.updateBatch(
					[{ id: 1, name: 'first' }, { id: 1, name: 'second' }],
					{ onRepeatedPk: 'refuse' },
				)).rejects.toMatchObject({
					message:
						'Invalid payload. Row 1 is sent more than once; send each row once, or '
						+ 'pass onRepeatedPk=lastWins.',
				});

				expect(tracker.history.all).toHaveLength(0);
			});

			it(oneLine`
				names the option of a repeated row's last change as the caller spells
				it
			`, async () => {
				await expect(service.updateBatch(
					[{ id: 1, name: 'first' }, { id: 1, name: 'second' }],
					{ onRepeatedPk: 'refuse', lastWinsSpelling: 'onRepeatedPk: lastWins' },
				)).rejects.toMatchObject({
					message:
						'Invalid payload. Row 1 is sent more than once; send each row once, or '
						+ 'pass onRepeatedPk: lastWins.',
				});

				expect(tracker.history.all).toHaveLength(0);
			});

			it(oneLine`
				refuses a hook answering with a key that is no integer before
				counting its rows
			`, async () => {
				vi.spyOn(emitter, 'emitFilter').mockResolvedValue([
					{ data: { name: 'first' }, keys: ['first-row'] },
					{ data: { name: 'second' }, keys: ['second-row'] },
				]);

				await expect(service.updateBatch([{ id: 1, name: 'first' }]))
					.rejects
					.toMatchObject({
						message:
							'Invalid payload. Primary key of test must be an integer instead '
							+ 'of "first-row".',
					});

				expect(tracker.history.all).toHaveLength(0);
			});

			it(oneLine`
				reports a row a hook added in place of one it cancelled
			`, async () => {
				tracker.on.update('test').response(1);

				vi.spyOn(emitter, 'emitFilter').mockResolvedValueOnce([
					{ data: { name: 'after' }, keys: [1, 3] },
				]);

				const hookAddedSpy = vi.fn();

				const updatedKeys = await service.updateMany([1, 2], { name: 'after' }, {
					allowFilterCancel: true,
					onHookAddedRows: hookAddedSpy,
					// upsertMany's own option, absent from the public overloads.
				} as never);

				expect(updatedKeys).toEqual([1, null]);
				expect(hookAddedSpy).toHaveBeenCalledTimes(1);

				expect(hookAddedSpy).toHaveBeenCalledWith([3], {
					canResolveSlicesFromRows: true,
					rows: [{
						fingerprint: { collection: 'test', pinnedScope: { id: ['3'] } },
						key: 3,
						row: null,
					}],
				});
			});

			it('refuses a hook answering with a row twice', async () => {
				const repeatingHook = (groups: UpdateGroup[]) => {
					return [...groups, groups[0]];
				};

				emitter.onFilter('test.items.update', repeatingHook);

				try {
					await expect(service.updateBatch([
						{ id: 1, name: 'first' },
						{ id: 2, name: 'other' },
					])).rejects.toMatchObject({
						message:
							'Invalid payload. A "items.update" filter hook answered with row 1 '
							+ 'more than once.',
					});

					expect(tracker.history.all).toHaveLength(0);
				}
				finally {
					emitter.offFilter('test.items.update', repeatingHook);
				}
			});

			it(oneLine`
				writes a row a hook answers with twice when a repeated row's last
				change wins
			`, async () => {
				const repeatingHook = (groups: UpdateGroup[]) => {
					return [...groups, { data: { name: 'last' }, keys: [1] }];
				};

				emitter.onFilter('test.items.update', repeatingHook);

				try {
					const answeredKeys = await service.updateBatch(
						[{ id: 1, name: 'first' }],
						{ onRepeatedPk: 'lastWins' },
					);

					expect(answeredKeys).toEqual([1]);
					expect(tracker.history.all).toHaveLength(2);
					expect(tracker.history.all[0]!.bindings).toEqual(['first', 1]);
					expect(tracker.history.all[1]!.bindings).toEqual(['last', 1]);
				}
				finally {
					emitter.offFilter('test.items.update', repeatingHook);
				}
			});

			it(oneLine`
				hands the hooks a key sent twice in one change once, answering both
			`, async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter');

				const answeredKeys = await service.updateMany([1, 1], { name: 'same' });

				expect(filterSpy.mock.calls[0]![1]).toEqual([
					{ data: { name: 'same' }, keys: [1] },
				]);

				expect(answeredKeys).toEqual([1, 1]);
				expect(tracker.history.all).toHaveLength(1);
				expect(tracker.history.all[0]!.bindings).toEqual(['same', 1]);
			});

			it('answers an empty batch without emitting anything', async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter');

				const keys = await service.updateBatch([]);

				expect(keys).toEqual([]);
				expect(filterSpy).not.toHaveBeenCalled();
			});

			it('answers an update naming no row without emitting anything', async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter');

				const keys = await service.updateMany([], { name: 'unused' });

				expect(keys).toEqual([]);
				expect(filterSpy).not.toHaveBeenCalled();
				expect(tracker.history.all).toHaveLength(0);
			});

			it('writes nothing for a group naming no row', async () => {
				const keys = await service.updateGroups([
					{ data: { name: 'unused' }, keys: [] },
					{ data: { name: 'written' }, keys: [1] },
				]);

				expect(keys).toEqual([1]);
				expect(tracker.history.all).toHaveLength(1);
				expect(tracker.history.all[0]!.bindings).toEqual(['written', 1]);
			});

			it('creates one related item per row that nests the same one', async () => {
				tracker.reset();
				tracker.on.insert('test').response([{ id: 9 }]);
				tracker.on.any('test').response({});
				tracker.on.any('children').response([]);

				const keys = await new ItemsService('children', { knex: db, schema })
					.updateBatch([
						{ id: 1, parent_id: { name: 'x' } },
						{ id: 2, parent_id: { name: 'x' } },
					]);

				expect(keys).toEqual([1, 2]);
				expect(tracker.history.insert).toHaveLength(2);
			});

			it(oneLine`
				emits each written group once when the transaction is retried
			`, async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

				// The second group fails its first attempt only, after the first group
				// was written: the retry writes both again.
				tracker.on.update((query) => query.bindings.includes('second'))
					.simulateErrorOnce(Object.assign(new Error('database is locked'), {
						code: 'SQLITE_BUSY',
					}));

				const updateListener = vi.fn();

				emitter.onAction('test.items.update', updateListener);

				try {
					await service.updateBatch(
						[{ id: 1, name: 'first' }, { id: 2, name: 'second' }],
						{ awaitActionHooks: true },
					);

					expect(updateListener).toHaveBeenCalledTimes(1);

					expect(updateListener).toHaveBeenCalledWith(
						expect.objectContaining({
							payload: [
								{ data: { name: 'first' }, keys: [1] },
								{ data: { name: 'second' }, keys: [2] },
							],
						}),
						expect.anything(),
					);
				}
				finally {
					emitter.offAction('test.items.update', updateListener);
					vi.mocked(getDatabaseClient).mockReturnValue('postgres');
				}
			});

			it(oneLine`
				hands a retried update's hook the data the caller sent, not what the
				failed attempt's hook made of it
			`, async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

				tracker.on.update((query) => query.bindings.includes('second!'))
					.simulateErrorOnce(Object.assign(new Error('database is locked'), {
						code: 'SQLITE_BUSY',
					}));

				const markGroups = (groups: any) => {
					for (const group of groups) {
						group.data.name += '!';
					}

					return groups;
				};

				const updateListener = vi.fn();

				emitter.onFilter('test.items.update', markGroups);
				emitter.onAction('test.items.update', updateListener);

				try {
					await service.updateBatch(
						[{ id: 1, name: 'first' }, { id: 2, name: 'second' }],
						{ awaitActionHooks: true },
					);

					expect(updateListener).toHaveBeenCalledWith(
						expect.objectContaining({
							payload: [
								{ data: { name: 'first!' }, keys: [1] },
								{ data: { name: 'second!' }, keys: [2] },
							],
						}),
						expect.anything(),
					);
				}
				finally {
					emitter.offFilter('test.items.update', markGroups);
					emitter.offAction('test.items.update', updateListener);
					vi.mocked(getDatabaseClient).mockReturnValue('postgres');
				}
			});

			it('snapshots the same rows before and after the write', async () => {
				// The pre-update snapshots cover the rows that are actually written; the
				// post-update one has to cover the same set or it re-reads rows nothing
				// touched and purges their slices — the exact scope-path query the batch
				// paths are trying to shed. The second snapshot reads the rows a hook
				// added, none here.
				const snapshotSpy = vi.spyOn(
					ItemScopedCacheService.prototype,
					'snapshot',
				);

				await service.updateBatch([
					{ id: 1 },
					{ id: 2, name: 'written' },
				]);

				expect(snapshotSpy.mock.calls).toEqual([[[2]], [[]], [[2]]]);

				snapshotSpy.mockRestore();
			});
		});

		describe('updateMany', () => {
			it('should run the update and validate user count for a non-empty payload', async () => {
				await service.updateMany([1], { name: 'test' }, { userIntegrityCheckFlags: UserIntegrityCheckFlag.All });

				expect(validateUserCountIntegrity).toHaveBeenCalled();
				// a real write opens a transaction and issues the update query
				expect(tracker.history.all.length).toBeGreaterThan(0);
			});

			it('should skip the update and not validate user count when the payload is empty', async () => {
				const keys = await service.updateMany([1], {}, { userIntegrityCheckFlags: UserIntegrityCheckFlag.All });

				// Nothing is written, but the key is still the caller's: the REST layer
				// reads it back into the response, as it does for a no-op batch row.
				expect(keys).toEqual([1]);
				expect(validateUserCountIntegrity).not.toHaveBeenCalled();
				expect(tracker.history.all).toHaveLength(0);
			});

			it('should skip the update when the payload only contains the primary key', async () => {
				const keys = await service.updateMany([1], { id: 1 }, { userIntegrityCheckFlags: UserIntegrityCheckFlag.All });

				expect(keys).toEqual([1]);
				expect(validateUserCountIntegrity).not.toHaveBeenCalled();
				expect(tracker.history.all).toHaveLength(0);
			});

			it('should skip the update when a nested relation is reduced to an empty alterations object', async () => {
				const keys = await service.updateMany(
					[1],
					{ children: { create: [], update: [], delete: [] } },
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.All },
				);

				expect(keys).toEqual([1]);
				expect(validateUserCountIntegrity).not.toHaveBeenCalled();
				// no query for the parent row nor the nested relation
				expect(tracker.history.all).toHaveLength(0);
			});

			it('should skip the update for a partial alterations object with only empty operations', async () => {
				for (const alterations of [{ create: [] }, { update: [] }, { delete: [] }, {}]) {
					const keys = await service.updateMany([1], { children: alterations });

					expect(keys).toEqual([1]);
				}

				expect(validateUserCountIntegrity).not.toHaveBeenCalled();
				expect(tracker.history.all).toHaveLength(0);
			});

			it('should NOT skip a bare empty relational array (it removes all existing children)', async () => {
				await service.updateMany([1], { children: [] });

				// the relation is processed (children are detached/removed), so queries are issued
				expect(tracker.history.all.length).toBeGreaterThan(0);
			});

			it('should NOT skip an alterations object that carries an operation', async () => {
				await service.updateMany([1], { children: { create: [], update: [], delete: [5] } });

				expect(tracker.history.all.length).toBeGreaterThan(0);
			});

			it.each([
				{ children: [7] },
				{ children: [{ id: 7 }] },
				{ children: { update: [{ id: 7 }] } },
			])(oneLine`
				refuses, when asked, to give one existing child to several rows,
				writing nothing: %j
			`, async (payload) => {
				await expect(service.updateMany(
					[1, 2],
					payload,
					{ refuseChildJoiningSeveralRows: true },
				))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: `"7" can't join more than one "test"`,
					}));

				expect(tracker.history.transactions).toEqual([{
					id: 0,
					state: 'rolled back',
					queries: [],
				}]);
			});

			it.each([
				{ batch: [{ id: 1, children: [7] }, { id: 2, children: [7] }] },
				{
					batch: [
						{ id: 1, children: [{ id: 7 }] },
						{ id: 2, children: { update: [{ id: 7 }] } },
					],
				},
			])(oneLine`
				refuses, when asked, to give one existing child to two rows of a
				batch, writing nothing: %j
			`, async ({ batch }) => {
				await expect(service.updateBatch(
					batch,
					{ refuseChildJoiningSeveralRows: true },
				))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: `"7" can't join more than one "test"`,
					}));

				expect(tracker.history.transactions).toEqual([{
					id: 0,
					state: 'rolled back',
					queries: [],
				}]);
			});

			it(oneLine`
				gives one existing child to several rows by default, the last one
				keeping it
			`, async () => {
				await expect(service.updateMany(
					[1, 2],
					{ children: { update: [{ id: 7 }] } },
				))
					.resolves
					.toEqual([1, 2]);
			});

			it(oneLine`
				refuses, when asked, to give one existing m2m junction row to
				several rows, writing nothing
			`, async () => {
				const tagsSchema = new SchemaBuilder()
					.collection('test', (c) => {
						c.field('id').id();
						c.field('tags').m2m('tags');
					})
					.collection('tags', (c) => {
						c.field('id').id();
					})
					.build();

				await expect(new ItemsService('test', { knex: db, schema: tagsSchema })
					.updateMany(
						[1, 2],
						{ tags: { update: [{ id: 7 }] } },
						{ refuseChildJoiningSeveralRows: true },
					))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: `"7" can't join more than one "test"`,
					}));

				expect(tracker.history.transactions).toEqual([{
					id: 0,
					state: 'rolled back',
					queries: [],
				}]);
			});

			it(oneLine`
				refuses, when asked, one junction row named under two spellings of
				its key by two rows, writing nothing
			`, async () => {
				const tagsSchema = new SchemaBuilder()
					.collection('test', (c) => {
						c.field('id').id();
						c.field('tags').m2m('tags');
					})
					.collection('tags', (c) => {
						c.field('id').id();
					})
					.build();

				await expect(new ItemsService('test', { knex: db, schema: tagsSchema })
					.updateBatch(
						[
							{ id: 1, tags: { update: [{ id: 7 }] } },
							{ id: 2, tags: { update: [{ id: '07' }] } },
						],
						{ refuseChildJoiningSeveralRows: true },
					))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: `"7" can't join more than one "test"`,
					}));

				expect(tracker.history.transactions).toEqual([{
					id: 0,
					state: 'rolled back',
					queries: [],
				}]);
			});

			it(oneLine`
				refuses, when asked, a junction key no integer spells for that key,
				not for joining several rows
			`, async () => {
				const tagsSchema = new SchemaBuilder()
					.collection('test', (c) => {
						c.field('id').id();
						c.field('tags').m2m('tags');
					})
					.collection('tags', (c) => {
						c.field('id').id();
					})
					.build();

				await expect(new ItemsService('test', { knex: db, schema: tagsSchema })
					.updateBatch(
						[
							{ id: 1, tags: { update: [{ id: 'abc' }] } },
							{ id: 2, tags: { update: [{ id: 'xyz' }] } },
						],
						{ refuseChildJoiningSeveralRows: true },
					))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: oneLine`
							Primary key of test_tags_junction must be an integer instead
							of "abc"
						`,
					}));
			});

			it(oneLine`
				refuses a missing string key rather than give its children to the
				payload's key, writing nothing
			`, async () => {
				const stringKeySchema = new SchemaBuilder()
					.collection('test', (c) => {
						c.field('id')
							.string()
							.primary();

						c.field('children').o2m('child', 'parent');
					})
					.build();

				await expect(new ItemsService('test', { knex: db, schema: stringKeySchema })
					.updateOne(
						// @ts-expect-error a caller can pass no key, which PrimaryKey refuses
						undefined,
						{ id: 'k5', children: { create: [{}] } },
					))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: 'Primary key of "test" must be a "string" instead of undefined',
					}));

				expect(tracker.history.all).toEqual([]);
			});

			it(oneLine`
				lets a last-winning batch give its child twice to the one row
			`, async () => {
				await expect(service.updateBatch(
					[
						{ id: 1, children: { update: [{ id: 7, name: 'first' }] } },
						{ id: 1, children: { update: [{ id: 7, name: 'second' }] } },
					],
					{ onRepeatedPk: 'lastWins' },
				))
					.resolves
					.toEqual([1, 1]);
			});

			// A list creates the children of every row in one insert, alterations
			// one insert per row
			it.each([
				{
					payload: { children: [{}] },
					insertedChildren: [{ id: 8 }, { id: 9 }],
					insertStatements: [
						{
							sql: 'insert into "children" ("parent_id") values (?), (?)',
							bindings: [1, 2],
						},
					],
				},
				{
					payload: { children: { create: [{}], delete: [7] } },
					insertedChildren: [{ id: 8 }],
					insertStatements: [
						{
							sql: 'insert into "children" ("parent_id") values (?)',
							bindings: [1],
						},
						{
							sql: 'insert into "children" ("parent_id") values (?)',
							bindings: [2],
						},
					],
				},
			])(oneLine`
				gives each of several rows its own child created inline: %j
			`, async ({ payload, insertedChildren, insertStatements }) => {
				tracker.on.insert('children').response(insertedChildren);

				await expect(service.updateMany([1, 2], payload))
					.resolves
					.toEqual([1, 2]);

				expect(tracker.history.insert).toMatchObject(insertStatements);
			});

			it('should NOT skip an object on a relational alias that is not alterations-shaped', async () => {
				await expect(service.updateMany([1], { children: { foo: 1 } })).rejects.toThrow();
			});

			it('should not emit an action hook when the update is skipped as a no-op', async () => {
				const emitActionSpy = vi.spyOn(emitter, 'emitAction');

				const keys = await service.updateMany([1], {});

				expect(keys).toEqual([1]);
				expect(emitActionSpy).not.toHaveBeenCalled();

				emitActionSpy.mockRestore();
			});

			it('should emit an action hook for a real write (control for the skip case)', async () => {
				const emitActionSpy = vi.spyOn(emitter, 'emitAction');

				await service.updateMany([1], { name: 'test' });

				expect(emitActionSpy).toHaveBeenCalled();

				emitActionSpy.mockRestore();
			});

			it('should skip when a filter hook strips the only changed field down to the primary key', async () => {
				// the decision is made on the post-hook payload, so a hook can turn a write into a no-op
				const emitFilterSpy = vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce([{ data: { id: 1 }, keys: [1] }]);

				const keys = await service.updateMany([1], { name: 'changed' });

				expect(keys).toEqual([1]);
				expect(tracker.history.all).toHaveLength(0);

				emitFilterSpy.mockRestore();
			});

			it('should write when a filter hook adds a real field to a would-be no-op payload', async () => {
				// the inverse: a PK-only payload that a hook enriches must no longer be skipped
				const emitFilterSpy = vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce([
						{ data: { id: 1, name: 'added' }, keys: [1] },
					]);

				await service.updateMany([1], { id: 1 });

				expect(tracker.history.all.length).toBeGreaterThan(0);

				emitFilterSpy.mockRestore();
			});

			it('should cancel the update and return a null per key when a filter returns null and cancel is allowed', async () => {
				// `history.update` lists only what an update handler matched.
				tracker.on.update('test').response(1);

				const filterSpy = vi.spyOn(emitter, 'emitFilter').mockResolvedValue(null);

				const result = await service.updateMany([1], { name: 'Test' }, { allowFilterCancel: true });

				expect(result).toEqual([null]);
				expect(tracker.history.update).toEqual([]);

				filterSpy.mockRestore();
			});

			it('runs the update filter inside the mutation transaction', async () => {
				const updateFilter = vi.fn((payload: unknown) => payload);

				emitter.onFilter('items.update', updateFilter);

				try {
					await service.updateMany([1], { name: 'Test' });

					expect(updateFilter).toHaveBeenCalledWith(
						[{ data: { name: 'Test' }, keys: [1] }],
						{
							collection: 'test',
							event: 'items.update',
							originalPayload: [{ data: { name: 'Test' }, keys: [1] }],
						},
						expect.objectContaining({
							transaction: expect.objectContaining({ isTransaction: true }),
							database: expect.objectContaining({ isTransaction: true }),
						}),
					);
				}
				finally {
					emitter.offFilter('items.update', updateFilter);
				}
			});

			it(oneLine`
				hands the updated filter the applied groups inside the mutation
				transaction
			`, async () => {
				const updatedFilter = vi.fn();

				emitter.onFilter('test.items.updated', updatedFilter);

				try {
					await service.updateMany([1], { name: 'Test' });

					expect(updatedFilter).toHaveBeenCalledWith(
						[{ data: { name: 'Test' }, keys: [1] }],
						{
							collection: 'test',
							event: 'test.items.updated',
							keys: [1],
							originalPayload: [{ data: { name: 'Test' }, keys: [1] }],
						},
						expect.objectContaining({
							transaction: expect.objectContaining({ isTransaction: true }),
							database: expect.objectContaining({ isTransaction: true }),
						}),
					);
				}
				finally {
					emitter.offFilter('test.items.updated', updatedFilter);
				}
			});

			it(oneLine`
				hands an updated filter a purge handle that declares no take-over
				inert
			`, async () => {
				const updatedFilter = vi.fn();

				emitter.onFilter('items.updated', updatedFilter);

				try {
					await service.updateMany([1], { name: 'Test' });

					// A skipPurgeFor here would spare a row an update hook took over and
					// moved, leaving its old slice cached.
					expect(updatedFilter).toHaveBeenCalledWith(
						expect.anything(),
						expect.anything(),
						expect.objectContaining({
							scopedCache: { purgeBy: expect.any(Function) },
						}),
					);
				}
				finally {
					emitter.offFilter('items.updated', updatedFilter);
				}
			});

			it('emits no updated event when emitEvents is false', async () => {
				const updatedFilter = vi.fn();

				emitter.onFilter('items.updated', updatedFilter);

				try {
					await service.updateMany([1], { name: 'Test' }, { emitEvents: false });

					expect(updatedFilter).not.toHaveBeenCalled();
				}
				finally {
					emitter.offFilter('items.updated', updatedFilter);
				}
			});

			it('rolls the update back when an updated filter throws', async () => {
				const refuseUpdated = () => {
					throw new Error('refused by the updated hook');
				};

				emitter.onFilter('items.updated', refuseUpdated);

				try {
					await expect(service.updateMany([1], { name: 'Test' }))
						.rejects
						.toThrow(new Error('refused by the updated hook'));

					expect(tracker.history.transactions).toEqual([{
						id: 0,
						state: 'rolled back',
						queries: [expect.objectContaining({
							sql: 'update "test" set "name" = ? where "id" in (?)',
						})],
					}]);
				}
				finally {
					emitter.offFilter('items.updated', refuseUpdated);
				}
			});

			it(oneLine`
				refuses an updated filter answering the groups it was handed
			`, async () => {
				const answerHandedGroups = (groups: unknown) => groups;

				emitter.onFilter('items.updated', answerHandedGroups);

				try {
					await expect(service.updateMany([1], { name: 'Test' }))
						.rejects
						.toThrow(new InvalidPayloadError({
							reason: 'A "items.updated" filter hook must return nothing: '
								+ 'the rows are already written',
						}));

					expect(tracker.history.transactions).toMatchObject([{
						state: 'rolled back',
					}]);
				}
				finally {
					emitter.offFilter('items.updated', answerHandedGroups);
				}
			});

			it(oneLine`
				runs the update's reads, checks and write inside its transaction
			`, async () => {
				const snapshotSpy = vi.spyOn(
					ItemScopedCacheService.prototype,
					'snapshot',
				);

				await service.updateMany(
					[1],
					{ name: 'Test' },
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.All },
				);

				expect(tracker.history.transactions).toEqual([{
					id: 0,
					state: 'committed',
					queries: [expect.objectContaining({
						sql: 'update "test" set "name" = ? where "id" in (?)',
					})],
				}]);

				// The re-read after the commit is the only one outside it.
				expect(snapshotSpy.mock.contexts).toEqual([
					expect.objectContaining({
						knex: expect.objectContaining({ isTransaction: true }),
					}),
					expect.objectContaining({
						knex: expect.objectContaining({ isTransaction: true }),
					}),
					expect.objectContaining({ knex: db }),
				]);

				expect(validateUserCountIntegrity).toHaveBeenCalledWith({
					flags: UserIntegrityCheckFlag.All,
					knex: expect.objectContaining({ isTransaction: true }),
				});
			});

			it(oneLine`
				hands the update filter one object as transaction and database
			`, async () => {
				const updateFilter = vi.fn((payload: unknown) => payload);

				emitter.onFilter('items.update', updateFilter);

				try {
					await service.updateMany([1], { name: 'Test' });

					const [[, , filterContext]] = updateFilter.mock.calls as any;

					expect(filterContext.transaction).toBe(filterContext.database);
				}
				finally {
					emitter.offFilter('items.update', updateFilter);
				}
			});

			it(oneLine`
				hands the update filter the caller's transaction when the service runs
				on one
			`, async () => {
				const updateFilter = vi.fn((payload: unknown) => payload);

				emitter.onFilter('items.update', updateFilter);

				try {
					await db.transaction(async (callerTrx) => {
						await new ItemsService('test', { knex: callerTrx, schema })
							.updateMany([1], { name: 'Test' });

						const [[, , filterContext]] = updateFilter.mock.calls as any;

						expect(filterContext.transaction).toBe(callerTrx);
					});
				}
				finally {
					emitter.offFilter('items.update', updateFilter);
				}
			});

			it(oneLine`
				commits what a cancelling update hook wrote through its transaction
			`, async () => {
				const writeThenCancel = async (
					_groups: unknown,
					_meta: unknown,
					context: any,
				) => {
					await context.transaction('test').update({ name: 'by-hook' });

					return null;
				};

				emitter.onFilter('items.update', writeThenCancel);

				try {
					await service.updateMany(
						[1],
						{ name: 'Test' },
						{ allowFilterCancel: true },
					);

					expect(tracker.history.transactions).toEqual([{
						id: 0,
						state: 'committed',
						queries: [expect.objectContaining({
							sql: 'update "test" set "name" = ?',
						})],
					}]);
				}
				finally {
					emitter.offFilter('items.update', writeThenCancel);
				}
			});

			it(oneLine`
				refuses an update a filter cancelled without allowFilterCancel, rolling
				its transaction back
			`, async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter').mockResolvedValue(null);

				await expect(service.updateMany([1], { name: 'Test' }))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: 'A filter hook cancelled the update, but this operation '
							+ 'requires it',
					}));

				expect(tracker.history.transactions).toEqual([{
					id: 0,
					state: 'rolled back',
					queries: [],
				}]);

				filterSpy.mockRestore();
			});

			it('refuses a grouped hook that answers with a single payload', async () => {
				// A hook written for one row answers with that row.
				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce({ name: 'changed' });

				await expect(
					service.updateMany([1], { name: 'Test' }),
				).rejects.toMatchObject({
					message:
						'Invalid payload. A "items.update" filter hook must return '
						+ 'the { data, keys }[] it received, a row it wrote itself as { key }, '
						+ 'no key both; '
						+ 'a hook that handles one row maps them with mapUpdateRows.',
				});

				expect(tracker.history.all).toHaveLength(0);
			});

			it('refuses a grouped answer carrying a property of its own', async () => {
				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce(
						Object.assign([{ data: { name: 'Test' }, keys: [1] }], {
							name: 'changed',
						}),
					);

				await expect(
					service.updateMany([1], { name: 'Test' }),
				).rejects.toMatchObject({
					message:
						'Invalid payload. A "items.update" filter hook must return '
						+ 'the { data, keys }[] it received, a row it wrote itself as { key }, '
						+ 'no key both; '
						+ 'a hook that handles one row maps them with mapUpdateRows.',
				});

				expect(tracker.history.all).toHaveLength(0);
			});

			it(oneLine`
				refuses a sparse grouped answer carrying a property of its own
			`, async () => {
				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce(Object.assign(new Array(3), {
						0: { data: { name: 'Test' }, keys: [1, 2] },
						2: { data: { name: 'Test' }, keys: [3] },
						extra: true,
					}));

				await expect(
					service.updateMany([1, 2, 3], { name: 'Test' }),
				).rejects.toThrow(InvalidPayloadError);

				expect(tracker.history.all).toHaveLength(0);
			});

			it('refuses a grouped hook deleting a field off the list', async () => {
				const groupHook = (payload: any) => {
					delete payload.name;

					return payload;
				};

				emitter.onFilter('items.update', groupHook);

				try {
					await expect(
						service.updateMany([1], { name: 'Test' }),
					).rejects.toMatchObject({
						message:
							'Invalid payload. A "items.update" filter hook must return the { '
							+ 'data, keys }[] it received, a row it wrote itself as { key }, no '
							+ 'key both; a hook that handles one row maps them with '
							+ 'mapUpdateRows.',
					});

					expect(tracker.history.all).toHaveLength(0);
				}
				finally {
					emitter.offFilter('items.update', groupHook);
				}
			});

			it('refuses a grouped hook setting a field on the list', async () => {
				const groupHook = (payload: any) => {
					payload.name = 'Changed';

					return payload;
				};

				emitter.onFilter('items.update', groupHook);

				try {
					await expect(
						service.updateMany([1], { name: 'Test' }),
					).rejects.toMatchObject({
						message:
							'Invalid payload. A "items.update" filter hook must return the { '
							+ 'data, keys }[] it received, a row it wrote itself as { key }, no '
							+ 'key both; a hook that handles one row maps them with '
							+ 'mapUpdateRows.',
					});

					expect(tracker.history.all).toHaveLength(0);
				}
				finally {
					emitter.offFilter('items.update', groupHook);
				}
			});

			it('refuses a grouped hook defining a field on the list', async () => {
				const groupHook = (payload: any) => {
					Object.defineProperty(payload, 'name', { value: 'Changed' });

					return payload;
				};

				emitter.onFilter('items.update', groupHook);

				try {
					await expect(
						service.updateMany([1], { name: 'Test' }),
					).rejects.toMatchObject({
						message:
							'Invalid payload. A "items.update" filter hook must return the { '
							+ 'data, keys }[] it received, a row it wrote itself as { key }, no '
							+ 'key both; a hook that handles one row maps them with '
							+ 'mapUpdateRows.',
					});

					expect(tracker.history.all).toHaveLength(0);
				}
				finally {
					emitter.offFilter('items.update', groupHook);
				}
			});

			it('refuses a grouped hook reading a field off the list', async () => {
				const groupHook = (payload: any) => {
					if (payload.name === 'Test') {
						throw new Error('The name "Test" is refused');
					}

					return payload;
				};

				emitter.onFilter('items.update', groupHook);

				try {
					await expect(
						service.updateMany([1], { name: 'Test' }),
					).rejects.toMatchObject({
						message:
							'Invalid payload. A "items.update" filter hook must return the { '
							+ 'data, keys }[] it received, a row it wrote itself as { key }, no '
							+ 'key both; a hook that handles one row maps them with '
							+ 'mapUpdateRows.',
					});

					expect(tracker.history.all).toHaveLength(0);
				}
				finally {
					emitter.offFilter('items.update', groupHook);
				}
			});

			it('refuses a malformed key before any update hook runs', async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter');

				await expect(service.updateMany(['abc'], { name: 'Test' })).rejects.toThrow(
					/integer/,
				);

				expect(filterSpy).not.toHaveBeenCalled();
			});

			it(oneLine`
				refuses an update over the batch limit before any update hook runs
			`, async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter');

				env['MAX_BATCH_MUTATION'] = 2;

				try {
					await expect(
						service.updateMany([1, 2, 3], { name: 'Test' }),
					).rejects.toThrow('Exceeded max batch mutation limit of 2');

					expect(filterSpy).not.toHaveBeenCalled();
				}
				finally {
					env['MAX_BATCH_MUTATION'] = 100000;
					filterSpy.mockRestore();
				}
			});

			it('still validates a key a hook added', async () => {
				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce([
						{ data: { name: 'y' }, keys: [1, 'abc'] },
					]);

				await expect(service.updateMany([1], { name: 'Test' })).rejects.toThrow(/integer/);

				expect(tracker.history.all).toHaveLength(0);
			});

			it('writes a key a hook added but answers only the keys sent', async () => {
				tracker.on.update('test').response(2);

				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce([
						{ data: { name: 'y' }, keys: [1, 2] },
					]);

				const answeredKeys = await service.updateMany([1], { name: 'Test' });

				expect(answeredKeys).toEqual([1]);
				expect(tracker.history.update).toHaveLength(1);
				expect(tracker.history.update[0]!.bindings).toEqual(['y', 1, 2]);
			});

			it(oneLine`
				refuses a dropped key the caller did not opt into cancelling
			`, async () => {
				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce([
						{ data: { name: 'y' }, keys: [1] },
					]);

				await expect(
					service.updateMany([1, 2], { name: 'Test' }),
				).rejects.toMatchObject({
					message:
						'Invalid payload. A filter hook cancelled a row of the update, but '
						+ 'this operation requires it.',
				});

				expect(tracker.history.all).toHaveLength(0);
			});

			it(oneLine`
				refuses an update hook that drops one of a row's two changes
			`, async () => {
				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce([
						{ data: { name: 'first' }, keys: [1] },
					]);

				await expect(service.updateBatch(
					[
						{ id: 1, name: 'first' },
						{ id: 1, name: 'second' },
					],
					{ onRepeatedPk: 'lastWins' },
				)).rejects.toMatchObject({
					message:
						'Invalid payload. A filter hook cancelled a row of the update, but '
						+ 'this operation requires it.',
				});

				expect(tracker.history.all).toHaveLength(0);
			});

			it('cancels the later change of a row an update hook dropped', async () => {
				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce([
						{ data: { name: 'first' }, keys: [1] },
					]);

				const answeredKeys = await service.updateBatch(
					[
						{ id: 1, name: 'first' },
						{ id: 1, name: 'second' },
					],
					{ allowFilterCancel: true, onRepeatedPk: 'lastWins' },
				);

				expect(answeredKeys).toEqual([1, null]);
				expect(tracker.history.all).toHaveLength(1);
				expect(tracker.history.all[0]!.bindings).toEqual(['first', 1]);
			});

			it('lets an update hook move a key to another group', async () => {
				vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce([
						{ data: { name: 'first' }, keys: [] },
						{ data: { name: 'second' }, keys: [1, 2] },
					]);

				const keys = await service.updateBatch([
					{ id: 1, name: 'first' },
					{ id: 2, name: 'second' },
				]);

				expect(keys).toEqual([1, 2]);

				// The emptied group is not written; both rows take the change they
				// were moved to.
				expect(tracker.history.all).toHaveLength(1);
				expect(tracker.history.all[0]!.bindings).toEqual(['second', 1, 2]);
			});

			it('still counts a key a hook added against the batch limit', async () => {
				const emitFilterSpy = vi
					.spyOn(emitter, 'emitFilter')
					.mockResolvedValueOnce([
						{ data: { name: 'y' }, keys: [1, 2, 3] },
					]);

				env['MAX_BATCH_MUTATION'] = 2;

				try {
					await expect(service.updateMany([1], { name: 'Test' })).rejects.toThrow(
						'Exceeded max batch mutation limit of 2',
					);
				}
				finally {
					env['MAX_BATCH_MUTATION'] = 100000;
					emitFilterSpy.mockRestore();
				}
			});

			it('should run the update normally when a filter returns a non-null payload', async () => {
				const filterSpy = vi
					.spyOn(emitter, 'emitFilter')
					.mockImplementation(async (_event: any, payload: any) => payload);

				const transactionSpy = vi.spyOn(db, 'transaction');

				const result = await service.updateMany([1], { name: 'Test' }, { allowFilterCancel: true });

				expect(transactionSpy).toHaveBeenCalled();
				expect(result).toEqual([1]);

				transactionSpy.mockRestore();
				filterSpy.mockRestore();
			});
		});

		describe('deleteMany', () => {
			it('should validate user count if requested', async () => {
				await service.deleteMany([1], { userIntegrityCheckFlags: UserIntegrityCheckFlag.All });

				expect(validateUserCountIntegrity).toHaveBeenCalled();
			});

			it('runs the delete filter inside the mutation transaction', async () => {
				const deleteFilter = vi.fn((payload: unknown) => payload);

				emitter.onFilter('items.delete', deleteFilter);

				try {
					await service.deleteMany([1]);

					expect(deleteFilter).toHaveBeenCalledWith(
						[1],
						{
							collection: 'test',
							event: 'items.delete',
							originalPayload: [1],
						},
						expect.objectContaining({
							transaction: expect.objectContaining({ isTransaction: true }),
							database: expect.objectContaining({ isTransaction: true }),
						}),
					);
				}
				finally {
					emitter.offFilter('items.delete', deleteFilter);
				}
			});

			it('should cancel the deletion and return a null per key when a filter returns null and cancel is allowed', async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter').mockResolvedValue(null);

				// `history.delete` lists only what a delete handler matched.
				tracker.on.delete('test').response(1);

				const result = await service.deleteMany([1], { allowFilterCancel: true });

				expect(result).toEqual([null]);
				expect(tracker.history.delete).toEqual([]);

				filterSpy.mockRestore();
			});

			it('should throw when a delete filter returns null but cancel is not allowed', async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter').mockResolvedValue(null);

				await expect(service.deleteMany([1])).rejects.toThrow(InvalidPayloadError);

				filterSpy.mockRestore();
			});

			it(oneLine`
				refuses a delete a filter cancelled without allowFilterCancel, rolling
				its transaction back
			`, async () => {
				const filterSpy = vi.spyOn(emitter, 'emitFilter').mockResolvedValue(null);

				await expect(service.deleteMany([1]))
					.rejects
					.toThrow(new InvalidPayloadError({
						reason: 'A filter hook cancelled the deletion, but this operation '
							+ 'requires it',
					}));

				expect(tracker.history.transactions).toEqual([{
					id: 0,
					state: 'rolled back',
					queries: [],
				}]);

				filterSpy.mockRestore();
			});

			it(oneLine`
				runs the delete's reads, checks and write inside its transaction
			`, async () => {
				const snapshotSpy = vi.spyOn(
					ItemScopedCacheService.prototype,
					'snapshot',
				);

				const onDeleteRowsSpy = vi.spyOn(
					ItemScopedCacheService.prototype,
					'rowsChangedByOnDelete',
				);

				await service.deleteMany(
					[1],
					{ userIntegrityCheckFlags: UserIntegrityCheckFlag.All },
				);

				expect(tracker.history.transactions).toEqual([{
					id: 0,
					state: 'committed',
					queries: [expect.objectContaining({
						sql: 'delete from "test" where "id" in (?)',
					})],
				}]);

				// The survivors' re-read after the commit is the only one outside it.
				expect(snapshotSpy.mock.contexts).toEqual([
					expect.objectContaining({
						knex: expect.objectContaining({ isTransaction: true }),
					}),
					expect.objectContaining({ knex: db }),
				]);

				expect(onDeleteRowsSpy.mock.contexts).toEqual([
					expect.objectContaining({
						knex: expect.objectContaining({ isTransaction: true }),
					}),
				]);

				expect(validateUserCountIntegrity).toHaveBeenCalledWith({
					flags: UserIntegrityCheckFlag.All,
					knex: expect.objectContaining({ isTransaction: true }),
				});
			});

			it(oneLine`
				purges the rows an ON DELETE rule changed in another collection by
				key, after the commit
			`, async () => {
				vi.spyOn(ItemScopedCacheService.prototype, 'rowsChangedByOnDelete')
					.mockResolvedValue({
						removedKeys: new Map(),
						rewrittenKeys: new Map([['children', [7]]]),
					});

				const purgeSpy = vi.spyOn(ItemScopedCacheService.prototype, 'purge');

				await service.deleteMany([1]);

				expect(purgeSpy.mock.contexts).toMatchObject([
					{ collection: 'test' },
					{ collection: 'children', knex: db },
				]);

				// The child's key pin twice: as it was, and as the rule rewrote it.
				expect(purgeSpy.mock.calls).toEqual([
					[
						[{ collection: 'test', pinnedScope: { id: ['1'] } }],
						expect.anything(),
						[],
						expect.objectContaining({ includeBareFingerprint: true }),
					],
					[
						[
							{ collection: 'children', pinnedScope: { id: ['7'] } },
							{ collection: 'children', pinnedScope: { id: ['7'] } },
						],
						undefined,
						[],
						{
							rows: {
								fingerprints: [
									{ collection: 'children', pinnedScope: { id: ['7'] } },
									{ collection: 'children', pinnedScope: { id: ['7'] } },
								],
								changed: null,
							},
						},
					],
				]);
			});

			it(oneLine`
				purges every collection an ON DELETE rule reaches whole when its rows
				could not all be named
			`, async () => {
				vi.spyOn(ItemScopedCacheService.prototype, 'rowsChangedByOnDelete')
					.mockResolvedValue(null);

				const purgeSpy = vi.spyOn(ItemScopedCacheService.prototype, 'purge');

				await service.deleteMany([1]);

				expect(purgeSpy).toHaveBeenCalledExactlyOnceWith(
					[{ collection: 'test', pinnedScope: { id: ['1'] } }],
					expect.anything(),
					['children'],
					expect.objectContaining({ includeBareFingerprint: true }),
				);
			});

			it(oneLine`
				purges a collection an ON DELETE rule rewrote whole when its rows fail
				to re-read after the commit, the delete still going through
			`, async () => {
				vi.spyOn(ItemScopedCacheService.prototype, 'rowsChangedByOnDelete')
					.mockResolvedValue({
						removedKeys: new Map(),
						rewrittenKeys: new Map([['children', [7]]]),
					});

				const realSnapshot = ItemScopedCacheService.prototype.snapshot;

				// In order: the deleted rows, the child's old slices, the deleted
				// collection's survivors, then the child's re-read.
				vi.spyOn(ItemScopedCacheService.prototype, 'snapshot')
					.mockImplementationOnce(realSnapshot)
					.mockImplementationOnce(realSnapshot)
					.mockImplementationOnce(realSnapshot)
					.mockRejectedValueOnce(new Error('re-read failed'));

				const purgeSpy = vi.spyOn(ItemScopedCacheService.prototype, 'purge');

				await expect(service.deleteMany([1])).resolves.toEqual([1]);

				expect(purgeSpy.mock.calls[1]).toEqual([
					null,
					undefined,
					[],
					{ rows: undefined },
				]);
			});

			it(oneLine`
				hands the delete filter one object as transaction and database
			`, async () => {
				const deleteFilter = vi.fn((payload: unknown) => payload);

				emitter.onFilter('items.delete', deleteFilter);

				try {
					await service.deleteMany([1]);

					const [[, , filterContext]] = deleteFilter.mock.calls as any;

					expect(filterContext.transaction).toBe(filterContext.database);
				}
				finally {
					emitter.offFilter('items.delete', deleteFilter);
				}
			});

			it(oneLine`
				commits what a cancelling delete hook wrote through its transaction
			`, async () => {
				const writeThenCancel = async (
					_keys: unknown,
					_meta: unknown,
					context: any,
				) => {
					await context.transaction('test').update({ name: 'by-hook' });

					return null;
				};

				emitter.onFilter('items.delete', writeThenCancel);

				try {
					await service.deleteMany([1], { allowFilterCancel: true });

					expect(tracker.history.transactions).toEqual([{
						id: 0,
						state: 'committed',
						queries: [expect.objectContaining({
							sql: 'update "test" set "name" = ?',
						})],
					}]);
				}
				finally {
					emitter.offFilter('items.delete', writeThenCancel);
				}
			});

			it(oneLine`
				deletes the keys the caller sent on every attempt, whatever a hook
				pushed into the array it was handed
			`, async () => {
				vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

				tracker.on.delete('test')
					.simulateErrorOnce(Object.assign(new Error('database is locked'), {
						code: 'SQLITE_BUSY',
					}));

				const pushKey = (keys: number[]) => {
					keys.push(9);

					return keys;
				};

				emitter.onFilter('test.items.delete', pushKey);

				try {
					await service.deleteMany([1]);

					expect(tracker.history.transactions).toEqual([
						{
							id: 0,
							state: 'rolled back',
							queries: [expect.objectContaining({
								sql: 'delete from "test" where "id" in (?)',
								bindings: [1],
							})],
						},
						{
							id: 1,
							state: 'committed',
							queries: [expect.objectContaining({
								sql: 'delete from "test" where "id" in (?)',
								bindings: [1],
							})],
						},
					]);
				}
				finally {
					emitter.offFilter('test.items.delete', pushKey);
					vi.mocked(getDatabaseClient).mockReturnValue('postgres');
				}
			});

			it('should run the deletion normally when a filter returns a non-null payload', async () => {
				const filterSpy = vi
					.spyOn(emitter, 'emitFilter')
					.mockImplementation(async (_event: any, payload: any) => payload);

				const transactionSpy = vi.spyOn(db, 'transaction');

				const result = await service.deleteMany([1], { allowFilterCancel: true });

				expect(transactionSpy).toHaveBeenCalled();
				expect(result).toEqual([1]);

				transactionSpy.mockRestore();
				filterSpy.mockRestore();
			});

			it('emits the delete filter exactly once (no double-fire)', async () => {
				const filterSpy = vi
					.spyOn(emitter, 'emitFilter')
					.mockImplementation(async (_event: any, payload: any) => payload);

				await service.deleteMany([1]);

				const deleteFilterCalls = filterSpy.mock.calls.filter(([event]) => {
					return [event].flat().includes('items.delete');
				});

				expect(deleteFilterCalls).toHaveLength(1);

				filterSpy.mockRestore();
			});

			it('translates a raw DB error from a direct delete write', async () => {
				const fkError: any = new Error(oneLine`
					update or delete on table "parent" violates foreign key
					constraint "child_parent_foreign" on table "child"
				`);

				fkError.code = '23503';
				fkError.table = 'child';
				fkError.detail = 'Key (id)=(1) is still referenced from table "child".';

				tracker.on.delete('test').simulateError(fkError);

				await expect(service.deleteMany([1])).rejects.toThrow(
					InvalidForeignKeyError,
				);
			});
		});

		describe('action hook emission (await / bypass)', () => {
			const macrotaskHandler = (onDone: () => void) => () =>
				new Promise<void>((resolve) => {
					setTimeout(() => {
						onDone();
						resolve();
					}, 0);
				});

			it('still resolves when an awaited action handler throws (error caught and logged)', async () => {
				const handler = () => Promise.reject(new Error('boom'));

				emitter.onAction('test.items.create', handler);

				try {
					// emitter.emitAction swallows per-event errors, so the mutation must not reject
					const outcome = await service.createOne({ name: 'Test' }, { awaitActionHooks: true }).then(
						() => 'resolved',
						() => 'rejected',
					);

					expect(outcome).toBe('resolved');
				} finally {
					emitter.offAction('test.items.create', handler);
				}
			});

			it('routes action events to bypassEmitAction and skips the emitter', async () => {
				const emitActionSpy = vi.spyOn(emitter, 'emitAction');
				const bypassEmitAction = vi.fn().mockResolvedValue(undefined);

				await service.createOne({ name: 'Test' }, { bypassEmitAction, awaitActionHooks: true });

				expect(bypassEmitAction).toHaveBeenCalled();
				expect(emitActionSpy).not.toHaveBeenCalled();

				emitActionSpy.mockRestore();
			});

			it('awaits async action handlers on update when awaitActionHooks is set', async () => {
				let actionCompleted = false;
				const handler = macrotaskHandler(() => (actionCompleted = true));

				emitter.onAction('test.items.update', handler);

				try {
					await service.updateMany([1], { name: 'test' }, { awaitActionHooks: true });
					expect(actionCompleted).toBe(true);
				} finally {
					emitter.offAction('test.items.update', handler);
				}
			});

			it('awaits async action handlers on delete when awaitActionHooks is set', async () => {
				let actionCompleted = false;
				const handler = macrotaskHandler(() => (actionCompleted = true));

				emitter.onAction('test.items.delete', handler);

				try {
					await service.deleteMany([1], { awaitActionHooks: true });
					expect(actionCompleted).toBe(true);
				} finally {
					emitter.offAction('test.items.delete', handler);
				}
			});
		});
	});

	describe('mutation tracker retry safety (#312)', () => {
		// #312: transaction() retries the handler on SQLITE_BUSY / cockroach 40001. The
		// mutation tracker lives outside the retried handler, so without a reset a retry
		// re-counts the nested M2O mutations onto the outer count -> over-count.
		// The fake knex below only needs isTransaction + a transaction() that runs the
		// handler; transaction() passes knex to the mocked getDatabaseClient only.
		const retryingKnex = {
			isTransaction: false,
			transaction: (handler: (trx: Knex) => Promise<unknown>) => {
				return handler({ isTransaction: true } as unknown as Knex);
			},
		} as unknown as Knex;

		function busyOnFirstAttempt(
			mutationTracker: ReturnType<ItemsService['createMutationTracker']>,
		) {
			let attempts = 0;

			return async function handler() {
				// The nested M2O count added inside the retried handler.
				mutationTracker.trackMutations(2);

				if (attempts++ === 0) {
					throw Object.assign(new Error('database is locked'), {
						code: 'SQLITE_BUSY',
					});
				}
			};
		}

		it('restores outer count on retry, nested not double-counted', async () => {
			vi.mocked(getDatabaseClient).mockReturnValueOnce('sqlite');
			const service = new ItemsService('test', { knex: db, schema });
			const mutationTracker = service.createMutationTracker();

			// The outer count (e.g. data.length), added once outside the transaction.
			mutationTracker.trackMutations(3);

			await transaction(
				retryingKnex,
				busyOnFirstAttempt(mutationTracker),
				mutationTracker.snapshot(),
			);

			// 3 outer + 2 nested, NOT 3 + 2 + 2 (the nested count re-added on retry).
			expect(mutationTracker.getCount()).toBe(5);
		});

		it('over-counts without the snapshot restore (control witness)', async () => {
			vi.mocked(getDatabaseClient).mockReturnValueOnce('sqlite');
			const service = new ItemsService('test', { knex: db, schema });
			const mutationTracker = service.createMutationTracker();

			mutationTracker.trackMutations(3);

			// No onRetry restore passed, so the bug reproduces.
			await transaction(retryingKnex, busyOnFirstAttempt(mutationTracker));

			expect(mutationTracker.getCount()).toBe(7);
		});

		it('does not wrongly exceed MAX_BATCH_MUTATION after a retry', async () => {
			const savedMax = env['MAX_BATCH_MUTATION'];
			// 3 outer + 2 nested = 5 <= 6, but the double-counted 7 would exceed it.
			env['MAX_BATCH_MUTATION'] = 6;

			try {
				vi.mocked(getDatabaseClient).mockReturnValueOnce('sqlite');
				const service = new ItemsService('test', { knex: db, schema });
				const mutationTracker = service.createMutationTracker();

				mutationTracker.trackMutations(3);

				await expect(
					transaction(
						retryingKnex,
						busyOnFirstAttempt(mutationTracker),
						mutationTracker.snapshot(),
					),
				).resolves.toBeUndefined();
			}
			finally {
				env['MAX_BATCH_MUTATION'] = savedMax;
			}
		});

		it('wrongly rejects at the limit without restore (control)', async () => {
			const savedMax = env['MAX_BATCH_MUTATION'];
			env['MAX_BATCH_MUTATION'] = 6;

			try {
				vi.mocked(getDatabaseClient).mockReturnValueOnce('sqlite');
				const service = new ItemsService('test', { knex: db, schema });
				const mutationTracker = service.createMutationTracker();

				mutationTracker.trackMutations(3);

				await expect(
					transaction(retryingKnex, busyOnFirstAttempt(mutationTracker)),
				).rejects.toThrow('Exceeded max batch mutation limit');
			}
			finally {
				env['MAX_BATCH_MUTATION'] = savedMax;
			}
		});
	});
});

describe('ItemsService — system collections, uuid PKs, revisions, singletons', () => {
	const shapesSchema = new SchemaBuilder()
		.collection('test', (c) => {
			c.field('id').id();
			c.field('name').string();
		})
		.collection('big_coll', (c) => {
			c.field('id').bigInteger()
				.primary();

			c.field('name').string();
		})
		.collection('code_coll', (c) => {
			c.field('code').string()
				.primary();

			c.field('name').string();
		})
		.collection('uuid_coll', (c) => {
			c.field('id').uuid()
				.primary();

			c.field('name').string();
		})
		// A system collection: eventScope becomes `users`, so the `${eventScope}.create/update/
		// delete/read/query` event-name branches run instead of the `items.*` ones.
		.collection('directus_users', (c) => {
			c.field('id').id();
			c.field('name').string();
		})
		// A singleton collection with a defaulted field so readSingleton can synthesize defaults.
		.collection('settings', (c) => {
			c.field('id').id();
			c.field('theme').string();
		})
		.build();

	shapesSchema.collections['settings']!.singleton = true;
	shapesSchema.collections['settings']!.fields['theme']!.defaultValue = 'auto';

	let db: Knex;
	let tracker: Tracker;

	beforeAll(() => {
		db = knex.default({ client: MockClient });
		tracker = createTracker(db);
	});

	beforeEach(() => {
		// this MockClient compiles no FOR UPDATE: the existence read takes no lock
		vi.spyOn(CapabilitiesHelper.prototype, 'supportsRowLocks')
			.mockReturnValue(false);
	});

	afterEach(() => {
		tracker.reset();
		revisionWrites.length = 0;
		revisionParentWrites.length = 0;
		revisionParentCalls.length = 0;
		revisionIds.issued = 0;
		vi.clearAllMocks();
		vi.restoreAllMocks();
		// A test writing its groups one by one runs off postgres, since this
		// MockClient has no dialect to compile their batch with.
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');
	});

	describe('system collection event scope', () => {
		const service = () => {
			return new ItemsService('directus_users', { knex: db, schema: shapesSchema });
		};

		it('createOne on a system collection emits `<scope>.create` events', async () => {
			tracker.on.insert('directus_users').response([1]);

			const key = await service().createOne({ name: 'admin' });

			expect(key).toBe(1);
		});

		it(oneLine`
			readByQuery on a system collection emits \`<scope>.query/read\` events
		`, async () => {
			tracker.on.select('directus_users').response([{ id: 1, name: 'admin' }]);

			const result = await service().readByQuery({});

			expect(result).toEqual([{ id: 1, name: 'admin' }]);
		});

		it('updateMany on a system collection emits `<scope>.update` events', async () => {
			tracker.on.select('directus_users').response([{ id: 1, name: 'admin' }]);
			tracker.on.update('directus_users').response(1);

			const keys = await service().updateMany([1], { name: 'renamed' });

			expect(keys).toEqual([1]);
		});

		it('deleteMany on a system collection emits `<scope>.delete` events', async () => {
			tracker.on.delete('directus_users').response(1);

			const keys = await service().deleteMany([1]);

			expect(keys).toEqual([1]);
		});
	});

	describe('uuid primary key', () => {
		const service = () => {
			return new ItemsService('uuid_coll', { knex: db, schema: shapesSchema });
		};

		const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

		it('createOne formats the returned uuid primary key', async () => {
			// The PayloadService generates the uuid PK from the field's special, so the stored key
			// is a valid uuid run through formatUUID (no-op on postgres) rather than the raw input.
			tracker.on.insert('uuid_coll')
				.response([{ id: '11111111-1111-1111-1111-111111111111' }]);

			const key = await service().createOne({ name: 'x' });

			expect(key).toMatch(uuidPattern);
		});

		it(oneLine`
			createMany formats uuid PKs through the batch insert path (postgres returns
			in order)
		`, async () => {
			// >1 row + postgres preservesInsertOrderInReturning() → the batch insert
			// branch, where
			// each returned uuid is run through formatUUID.
			tracker.on.insert('uuid_coll').response([
				{ id: '11111111-1111-1111-1111-111111111111' },
				{ id: '22222222-2222-2222-2222-222222222222' },
			]);

			const keys = await service().createMany([{ name: 'a' }, { name: 'b' }]);

			expect(keys).toHaveLength(2);
			expect(keys[0]).toMatch(uuidPattern);
			expect(keys[1]).toMatch(uuidPattern);
		});

		it('createMany batch insert reads a bare scalar returning value', async () => {
			// A driver that returns bare PKs (not `{ id }` objects) exercises the `: row` arm.
			const service = new ItemsService('test', { knex: db, schema: shapesSchema });
			tracker.on.insert('test').response([1, 2]);

			const keys = await service.createMany([{ name: 'a' }, { name: 'b' }]);

			expect(keys).toEqual([1, 2]);
		});

		it('refuses a batch sending one uuid twice, once in capitals', async () => {
			const filterSpy = vi.spyOn(emitter, 'emitFilter');

			await expect(service().updateBatch([
				{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'first' },
				{ id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', name: 'second' },
			])).rejects.toMatchObject({
				message:
					'Invalid payload. Row aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa is sent more '
					+ 'than once; send each row once.',
			});

			expect(filterSpy).not.toHaveBeenCalled();
			expect(tracker.history.all).toHaveLength(0);
		});

		it(oneLine`
			hands the hooks a uuid sent twice in one change once, answering both
		`, async () => {
			tracker.on.update('uuid_coll').response(1);
			const filterSpy = vi.spyOn(emitter, 'emitFilter');

			const answeredKeys = await service().updateMany([
				'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
				'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
			], { name: 'same' });

			expect(filterSpy.mock.calls[0]![1]).toEqual([{
				data: { name: 'same' },
				keys: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
			}]);

			expect(answeredKeys).toEqual([
				'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
				'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
			]);
		});

		it(oneLine`
			writes a uuid sent twice side by side under lastWins once in the
			statement
		`, async () => {
			tracker.on.update('uuid_coll').response(1);

			await service().updateBatch([
				{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'same' },
				{ id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', name: 'same' },
			], { onRepeatedPk: 'lastWins' });

			expect(tracker.history.update).toHaveLength(1);

			expect(tracker.history.update[0]!.bindings).toEqual([
				'same',
				'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
			]);
		});

		it('keeps a row a hook answers with its uuid in capitals', async () => {
			tracker.on.update('uuid_coll').response(1);

			vi.spyOn(emitter, 'emitFilter').mockResolvedValueOnce([{
				data: { name: 'after' },
				keys: ['AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'],
			}]);

			const answeredKeys = await service().updateMany(
				['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
				{ name: 'after' },
			);

			expect(answeredKeys).toEqual(['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
		});

		it(oneLine`
			refuses a uuid taken over in capitals and left in a group in lowercase
		`, async () => {
			tracker.on.update('uuid_coll').response(1);

			vi.spyOn(emitter, 'emitFilter').mockResolvedValue([
				{
					data: { name: 'after' },
					keys: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
				},
				{ key: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' },
			]);

			await expect(service().updateMany(
				['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
				{ name: 'after' },
			)).rejects.toMatchObject({
				message:
					'Invalid payload. A "items.update" filter hook took row '
					+ 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa over as { key } but also left it '
					+ 'in a { data, keys } group; answer each row one way.',
			});

			expect(tracker.history.update).toHaveLength(0);
		});
	});

	describe('bigInteger primary key', () => {
		it('refuses a batch sending a row twice, once with a leading zero', async () => {
			const filterSpy = vi.spyOn(emitter, 'emitFilter');

			await expect(new ItemsService('big_coll', {
				knex: db,
				schema: shapesSchema,
			}).updateBatch([
				{ id: 5, name: 'first' },
				{ id: '05', name: 'second' },
			])).rejects.toMatchObject({
				message:
					'Invalid payload. Row 5 is sent more than once; send each row once.',
			});

			expect(filterSpy).not.toHaveBeenCalled();
			expect(tracker.history.all).toHaveLength(0);
		});

		it('keeps a row a hook answers with its key with a leading zero', async () => {
			tracker.on.update('big_coll').response(1);

			vi.spyOn(emitter, 'emitFilter').mockResolvedValueOnce([{
				data: { name: 'after' },
				keys: ['05'],
			}]);

			const updatedKeys = await new ItemsService('big_coll', {
				knex: db,
				schema: shapesSchema,
			}).updateMany([5], { name: 'after' });

			expect(updatedKeys).toEqual([5]);
		});

		it('upserts onto the row its read finds under another spelling', async () => {
			tracker.on.select('big_coll').response([{ id: '5' }]);
			tracker.on.update('big_coll').response(1);

			const upsertedKeys = await new ItemsService('big_coll', {
				knex: db,
				schema: shapesSchema,
			}).upsertMany([{ id: '05', name: 'after' }]);

			expect(upsertedKeys).toEqual(['05']);
			expect(tracker.history.insert).toHaveLength(0);
			expect(tracker.history.update).toHaveLength(1);
		});

		it('keeps two keys apart past the safe integers', async () => {
			vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

			tracker.on.update('big_coll').response(1);

			const updatedKeys = await new ItemsService('big_coll', {
				knex: db,
				schema: shapesSchema,
			}).updateBatch([
				{ id: '9007199254740992', name: 'first' },
				{ id: '9007199254740993', name: 'second' },
			]);

			expect(updatedKeys).toEqual(['9007199254740992', '9007199254740993']);
			expect(tracker.history.update).toHaveLength(2);
		});

		it('names a key past the safe integers as it was sent', async () => {
			await expect(new ItemsService('big_coll', {
				knex: db,
				schema: shapesSchema,
			}).updateBatch([
				{ id: '9007199254740993', name: 'first' },
				{ id: '9007199254740993', name: 'second' },
			])).rejects.toMatchObject({
				message:
					'Invalid payload. Row 9007199254740993 is sent more than once; send each '
					+ 'row once.',
			});

			expect(tracker.history.all).toHaveLength(0);
		});
	});

	describe('string primary key', () => {
		it('refuses a batch sending a row twice', async () => {
			await expect(new ItemsService('code_coll', {
				knex: db,
				schema: shapesSchema,
			}).updateBatch([
				{ code: 'a', name: 'first' },
				{ code: 'a', name: 'second' },
			])).rejects.toMatchObject({
				message:
					'Invalid payload. Row a is sent more than once; send each row once.',
			});

			expect(tracker.history.all).toHaveLength(0);
		});

		it('writes two keys apart that differ in case only', async () => {
			vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

			tracker.on.update('code_coll').response(1);

			const updatedKeys = await new ItemsService('code_coll', {
				knex: db,
				schema: shapesSchema,
			}).updateBatch([
				{ code: 'a', name: 'first' },
				{ code: 'A', name: 'second' },
			]);

			expect(updatedKeys).toEqual(['a', 'A']);
			expect(tracker.history.update).toHaveLength(2);
		});
	});

	describe('updateByQuery / deleteByQuery key resolution', () => {
		const service = () => new ItemsService('test', { knex: db, schema: shapesSchema });

		it('deleteByQuery deletes the keys the query resolves', async () => {
			tracker.on.select('test').response([{ id: 1 }, { id: 2 }]);
			tracker.on.delete('test').response(2);

			const keys = await service().deleteByQuery({ filter: { name: { _eq: 'x' } } });

			expect(keys).toEqual([1, 2]);
		});

		it('deleteByQuery returns [] when the query matches nothing', async () => {
			tracker.on.select('test').response([]);

			const keys = await service().deleteByQuery({ filter: { name: { _eq: 'nope' } } });

			expect(keys).toEqual([]);
		});

		it('updateByQuery returns [] when the query matches nothing', async () => {
			tracker.on.select('test').response([]);

			const keys = await service().updateByQuery(
				{ filter: { name: { _eq: 'nope' } } },
				{ name: 'y' },
			);

			expect(keys).toEqual([]);
		});

		it('updateByQuery updates the keys the query resolves', async () => {
			tracker.on.select('test').response([{ id: 1 }]);
			tracker.on.update('test').response(1);

			const keys = await service().updateByQuery(
				{ filter: { name: { _eq: 'x' } } },
				{ name: 'y' },
			);

			expect(keys).toEqual([1]);
		});

		it(oneLine`
			updateByQuery reads its keys without read hooks under emitEvents: false
		`, async () => {
			tracker.on.select('test').response([{ id: 1 }]);
			tracker.on.update('test').response(1);
			const readFilter = vi.fn((rows) => rows);
			emitter.onFilter('test.items.read', readFilter);

			try {
				await service().updateByQuery(
					{ filter: { name: { _eq: 'x' } } },
					{ name: 'y' },
					{ emitEvents: false },
				);

				expect(readFilter).not.toHaveBeenCalled();
			}
			finally {
				emitter.offFilter('test.items.read', readFilter);
			}
		});

		it('updateByQuery reads its keys with read hooks by default', async () => {
			tracker.on.select('test').response([{ id: 1 }]);
			tracker.on.update('test').response(1);
			const readFilter = vi.fn((rows) => rows);
			emitter.onFilter('test.items.read', readFilter);

			try {
				await service().updateByQuery(
					{ filter: { name: { _eq: 'x' } } },
					{ name: 'y' },
				);

				expect(readFilter).toHaveBeenCalledTimes(1);
			}
			finally {
				emitter.offFilter('test.items.read', readFilter);
			}
		});
	});

	describe('a create revision names a nested row by its key', () => {
		const nestingSchema = new SchemaBuilder()
			.collection('carrier', (c) => {
				c.field('id').id();
				c.field('title').string();
				c.field('owner').m2o('owner');
				c.field('collection').string();
				c.field('item').a2o(['page']);
			})
			.collection('owner', (c) => {
				c.field('id').id();
				c.field('name').string();
			})
			.collection('page', (c) => {
				c.field('id').id();
				c.field('name').string();
			})
			.build();

		nestingSchema.collections['carrier']!.accountability = 'all';
		nestingSchema.collections['owner']!.accountability = null;
		nestingSchema.collections['page']!.accountability = null;

		const carrierService = () => {
			return new ItemsService('carrier', {
				knex: db,
				schema: nestingSchema,
				accountability: {
					user: 'u1',
					role: 'r1',
					admin: true,
					app: true,
				} as any,
			});
		};

		it('stores an M2O row created inline as its key', async () => {
			// Ahead of the owner's: the carrier's insert names an `owner` column.
			tracker.on.insert('carrier').response([{ id: 1 }, { id: 2 }]);
			tracker.on.select('owner').response([]);
			tracker.on.insert('owner').response([{ id: 5 }]);
			// A key given on a serial column resets its sequence after the insert.
			tracker.on.any(/SETVAL/).response([]);

			await carrierService().createMany([
				{ id: 1, title: 'a', owner: { id: 5, name: 'made' } },
				{ id: 2, title: 'b' },
			]);

			expect(revisionWrites).toEqual([[
				{
					activity: 1,
					collection: 'carrier',
					item: 1,
					data: '{"id":1,"title":"a","owner":5}',
					delta: '{"id":1,"title":"a","owner":5}',
				},
				{
					activity: 2,
					collection: 'carrier',
					item: 2,
					data: '{"id":2,"title":"b"}',
					delta: '{"id":2,"title":"b"}',
				},
			]]);
		});

		it('stores an A2O row created inline as its key', async () => {
			tracker.on.select('page').response([]);
			tracker.on.insert('page').response([{ id: 7 }]);
			// A key given on a serial column resets its sequence after the insert.
			tracker.on.any(/SETVAL/).response([]);
			tracker.on.insert('carrier').response([{ id: 1 }]);

			await carrierService().createOne({
				id: 1,
				collection: 'page',
				item: { id: 7, name: 'made' },
			});

			expect(revisionWrites).toEqual([[{
				activity: 1,
				collection: 'carrier',
				item: 1,
				data: '{"id":1,"collection":"page","item":7}',
				delta: '{"id":1,"collection":"page","item":7}',
			}]]);
		});
	});

	describe('updateMany writes revisions when accountability tracks all', () => {
		it('snapshots the read rows into revision data', async () => {
			const accountabilitySchema = new SchemaBuilder()
				.collection('tracked', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build();

			accountabilitySchema.collections['tracked']!.accountability = 'all';

			const service = new ItemsService('tracked', {
				knex: db,
				schema: accountabilitySchema,
				accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
			});

			tracker.on.update('tracked').response(1);
			// readMany re-reads the post-update rows; these become the revision `snapshots`.
			tracker.on.select('tracked').response([{ id: 1, name: 'after' }]);

			const keys = await service.updateMany([1], { name: 'after' });

			expect(keys).toEqual([1]);

			expect(revisionWrites[0]).toMatchObject([
				{ item: 1, data: '{"id":1,"name":"after"}' },
			]);
		});

		it('hands every revision id to onRevisionCreate', async () => {
			const accountabilitySchema = new SchemaBuilder()
				.collection('tracked', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build();

			accountabilitySchema.collections['tracked']!.accountability = 'all';

			const service = new ItemsService('tracked', {
				knex: db,
				schema: accountabilitySchema,
				accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
			});

			tracker.on.update('tracked').response(2);

			tracker.on.select('tracked').response([
				{ id: 1, name: 'after' },
				{ id: 2, name: 'after' },
			]);

			// Only a caller inside the process passes this — it is how a nested write
			// hands its revisions up to the update that contains it, so no route can
			// reach it.
			const reported: unknown[] = [];

			await service.updateMany([1, 2], { name: 'after' }, {
				onRevisionCreate: (id) => reported.push(id),
			});

			// One per revision the writer created, in the order it created them.
			expect(reported).toEqual([1, 2]);
		});

		it('files nested revisions under the first item', async () => {
			const nestedSchema = new SchemaBuilder()
				.collection('tracked_parent', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.collection('tracked_child', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('owner').m2o('tracked_parent');
				})
				.build();

			nestedSchema.collections['tracked_parent']!.accountability = 'all';
			nestedSchema.collections['tracked_child']!.accountability = 'all';

			const service = new ItemsService('tracked_child', {
				knex: db,
				schema: nestedSchema,
				accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
			});

			tracker.on.insert('tracked_parent').response([1]);
			tracker.on.select('tracked_parent').response([{ id: 1, name: 'owner' }]);
			tracker.on.update('tracked_child').response(2);

			tracker.on.select('tracked_child').response([
				{ id: 1, name: 'after' },
				{ id: 2, name: 'after' },
			]);

			// The nested owner is written once for the whole call, so its revision
			// cannot belong to every updated row. The first row is treated as the
			// root and the nested revisions are filed under it.
			await service.updateMany([1, 2], {
				name: 'after',
				owner: { name: 'owner' },
			});

			// The owner's revision is issued first, then the two child revisions, so
			// the nested id and the root it is filed under are distinguishable.
			expect(revisionParentWrites).toEqual([
				{ keys: [1], data: { parent: 2 } },
			]);
		});

		it('files each snapshot under its own item, not by read order', async () => {
			const accountabilitySchema = new SchemaBuilder()
				.collection('tracked', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build();

			accountabilitySchema.collections['tracked']!.accountability = 'all';

			const service = new ItemsService('tracked', {
				knex: db,
				schema: accountabilitySchema,
				accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
			});

			tracker.on.update('tracked').response(2);

			// `readMany` applies no ordering, so the rows may come back in any order —
			// here reversed, which is what positional pairing got wrong.
			tracker.on.select('tracked').response([
				{ id: 2, name: 'second' },
				{ id: 1, name: 'first' },
			]);

			revisionWrites.length = 0;

			await service.updateMany([1, 2], { name: 'after' });

			const rows = revisionWrites[0];

			expect(rows).toHaveLength(2);

			expect(rows!.map((row) => [row.item, JSON.parse(row.data)])).toEqual([
				[1, { id: 1, name: 'first' }],
				[2, { id: 2, name: 'second' }],
			]);
		});

		it('pairs snapshots when the caller passes the keys as strings', async () => {
			const accountabilitySchema = new SchemaBuilder()
				.collection('tracked', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build();

			accountabilitySchema.collections['tracked']!.accountability = 'all';

			const service = new ItemsService('tracked', {
				knex: db,
				schema: accountabilitySchema,
				accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
			});

			tracker.on.update('tracked').response(2);

			tracker.on.select('tracked').response([
				{ id: 2, name: 'second' },
				{ id: 1, name: 'first' },
			]);

			// A REST caller hands the keys through as strings while the driver
			// answers with numbers, so both sides of the lookup need coercing.
			await service.updateMany(['1', '2'], { name: 'after' });

			const rows = revisionWrites[0];

			expect(rows).toHaveLength(2);

			expect(rows!.map((row) => [row.item, JSON.parse(row.data)])).toEqual([
				['1', { id: 1, name: 'first' }],
				['2', { id: 2, name: 'second' }],
			]);
		});

		it('emits neither update event when emitEvents is off', async () => {
			tracker.on.update('test').response(1);
			tracker.on.select('test').response([{ id: 1 }]);

			const filterSpy = vi.spyOn(emitter, 'emitFilter');
			const actionSpy = vi.spyOn(emitter, 'emitAction');

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			const keys = await service.updateMany(
				[1],
				{ name: 'quiet' },
				{ emitEvents: false },
			);

			// The write still lands; only the announcing is suppressed.
			expect(keys).toEqual([1]);
			expect(tracker.history.update).toHaveLength(1);
			expect(filterSpy).not.toHaveBeenCalled();
			expect(actionSpy).not.toHaveBeenCalled();
		});

		it('emits neither create event when emitEvents is off', async () => {
			tracker.on.insert('test').response([{ id: 1 }]);

			const filterSpy = vi.spyOn(emitter, 'emitFilter');
			const actionSpy = vi.spyOn(emitter, 'emitAction');

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			const keys = await service.createMany(
				[{ name: 'quiet' }],
				{ emitEvents: false },
			);

			expect(keys).toEqual([1]);
			expect(tracker.history.insert).toHaveLength(1);
			expect(filterSpy).not.toHaveBeenCalled();
			expect(actionSpy).not.toHaveBeenCalled();
		});

		it('emits neither delete event when emitEvents is off', async () => {
			tracker.on.delete('test').response(1);

			const filterSpy = vi.spyOn(emitter, 'emitFilter');
			const actionSpy = vi.spyOn(emitter, 'emitAction');

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			const keys = await service.deleteMany([1], { emitEvents: false });

			expect(keys).toEqual([1]);
			expect(tracker.history.delete).toHaveLength(1);
			expect(filterSpy).not.toHaveBeenCalled();
			expect(actionSpy).not.toHaveBeenCalled();
		});

		it('pairs snapshots when the keys cross a digit boundary', async () => {
			const accountabilitySchema = new SchemaBuilder()
				.collection('tracked', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build();

			accountabilitySchema.collections['tracked']!.accountability = 'all';

			const service = new ItemsService('tracked', {
				knex: db,
				schema: accountabilitySchema,
				accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
			});

			tracker.on.update('tracked').response(3);

			// The read answers in numeric order, which is also insertion order here.
			tracker.on.select('tracked').response([
				{ id: 8, name: 'eight' },
				{ id: 9, name: 'nine' },
				{ id: 10, name: 'ten' },
			]);

			revisionWrites.length = 0;

			// `updateMany` sorts the keys with no comparator, so 8, 9, 10 becomes
			// 10, 8, 9 — the read order and the key order disagree on every row
			// whenever an integer key set crosses a digit boundary.
			await service.updateMany([8, 9, 10], { name: 'after' });

			const rows = revisionWrites[0];

			expect(rows).toHaveLength(3);

			expect(rows!.map((row) => [row.item, JSON.parse(row.data).name])).toEqual([
				[10, 'ten'],
				[8, 'eight'],
				[9, 'nine'],
			]);
		});
	});

	describe('items.update fires once per update', () => {
		it('emits the grouped events once', async () => {
			tracker.on.update('test').response(3);
			tracker.on.select('test').response([{ id: 1 }, { id: 2 }, { id: 3 }]);

			const filterSpy = vi.spyOn(emitter, 'emitFilter');
			const actionSpy = vi.spyOn(emitter, 'emitAction');

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			await service.updateMany([1, 2, 3], { name: 'after' });

			expect(filterSpy.mock.calls).toEqual([
				[
					['items.update', 'test.items.update'],
					[{ data: { name: 'after' }, keys: [1, 2, 3] }],
					{ collection: 'test' },
					expect.anything(),
				],
			]);

			expect(actionSpy.mock.calls).toEqual([
				[
					['items.update', 'test.items.update'],
					{
						payload: [{ data: { name: 'after' }, keys: [1, 2, 3] }],
						collection: 'test',
					},
					expect.anything(),
				],
			]);
		});
	});

	describe('a guard error of a row a hook cancels', () => {
		const cancelGuardedRow = (groups: UpdateGroup[]) => {
			return mapUpdateRows(groups, (data, key) => {
				return key === 'b6d7c3f0-6a2e-4f0b-9a51-2f4a8e1c0d22'
					? null
					: data;
			});
		};

		beforeEach(() => {
			emitter.onFilter('users.update', cancelGuardedRow);
		});

		afterEach(() => {
			emitter.offFilter('users.update', cancelGuardedRow);
		});

		it('writes the sibling rows', async () => {
			tracker.on.update('directus_users').response(1);

			const result = await new UsersService({
				knex: db,
				schema: new SchemaBuilder()
					.collection('directus_users', (c) => {
						c.field('id').uuid()
							.primary();

						c.field('first_name').string();
						c.field('tfa_secret').string();
					})
					.build(),
			}).updateBatch(
				[
					{
						id: '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0',
						first_name: 'Ada',
					},
					{
						id: 'b6d7c3f0-6a2e-4f0b-9a51-2f4a8e1c0d22',
						tfa_secret: 'secret',
					},
				],
				{ allowFilterCancel: true },
			);

			expect(result).toEqual(['0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', null]);
		});
	});

	describe('a users upsert moving users to another role', () => {
		beforeEach(() => {
			vi.mocked(flushResponseCache).mockClear();
		});

		it('flushes the response cache once the upsert commits', async () => {
			tracker.on.select('directus_users').response([
				{ id: '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0' },
				{ id: 'b6d7c3f0-6a2e-4f0b-9a51-2f4a8e1c0d22' },
			]);

			tracker.on.update('directus_users').response(1);

			const transactionStates: string[][] = [];

			vi.mocked(flushResponseCache).mockImplementationOnce(async () => {
				transactionStates.push(
					tracker.history.transactions.map((trx) => trx.state),
				);
			});

			await new UsersService({
				knex: db,
				schema: new SchemaBuilder()
					.collection('directus_users', (c) => {
						c.field('id').uuid()
							.primary();

						c.field('role').uuid();
					})
					.build(),
			}).upsertMany([
				{
					id: '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0',
					role: '4ccdb196-14b3-4ed1-b9da-c1978be07ca2',
				},
				{
					id: 'b6d7c3f0-6a2e-4f0b-9a51-2f4a8e1c0d22',
					role: '4ccdb196-14b3-4ed1-b9da-c1978be07ca2',
				},
			]);

			expect(flushResponseCache).toHaveBeenCalledExactlyOnceWith({
				clear: expect.any(Function),
				delete: expect.any(Function),
			});

			expect(transactionStates).toEqual([['committed']]);
		});

		it('hands the flush to a caller that opted out', async () => {
			tracker.on.select('directus_users').response([
				{ id: '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0' },
			]);

			tracker.on.update('directus_users').response(1);

			const onResponseCacheFlushDeferred = vi.fn();

			await new UsersService({
				knex: db,
				schema: new SchemaBuilder()
					.collection('directus_users', (c) => {
						c.field('id').uuid()
							.primary();

						c.field('role').uuid();
					})
					.build(),
			}).upsertMany(
				[
					{
						id: '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0',
						role: '4ccdb196-14b3-4ed1-b9da-c1978be07ca2',
					},
				],
				{ autoPurgeCache: false, onResponseCacheFlushDeferred },
			);

			expect(flushResponseCache).not.toHaveBeenCalled();
			expect(onResponseCacheFlushDeferred).toHaveBeenCalledOnce();
		});

		it('logs a flush that fails once the upsert committed', async () => {
			tracker.on.select('directus_users').response([
				{ id: '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0' },
			]);

			tracker.on.update('directus_users').response(1);

			const flushFailure = new Error('connect ECONNREFUSED 127.0.0.1:6379');

			vi.mocked(flushResponseCache).mockRejectedValueOnce(flushFailure);

			const upsertedKeys = await new UsersService({
				knex: db,
				schema: new SchemaBuilder()
					.collection('directus_users', (c) => {
						c.field('id').uuid()
							.primary();

						c.field('role').uuid();
					})
					.build(),
			}).upsertMany([
				{
					id: '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0',
					role: '4ccdb196-14b3-4ed1-b9da-c1978be07ca2',
				},
			]);

			expect(upsertedKeys).toEqual(['0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0']);

			expect(useLogger().error).toHaveBeenCalledWith(
				flushFailure,
				oneLine`[cache] the response-cache flush a batch held until its
					transaction settled failed: Error: connect ECONNREFUSED 127.0.0.1:6379`,
			);
		});
	});

	describe('a system collection batch sending a row twice', () => {
		it('refuses a users batch sending a user twice by default', async () => {
			const filterSpy = vi.spyOn(emitter, 'emitFilter');

			await expect(new UsersService({
				knex: db,
				schema: new SchemaBuilder()
					.collection('directus_users', (c) => {
						c.field('id').uuid()
							.primary();

						c.field('first_name').string();
					})
					.build(),
			}).updateBatch([
				{ id: '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', first_name: 'Ada' },
				{ id: '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0', first_name: 'Grace' },
			])).rejects.toMatchObject({
				message:
					'Invalid payload. Row 0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0 is sent '
					+ 'more than once; send each row once.',
			});

			expect(filterSpy).not.toHaveBeenCalled();
			expect(tracker.history.all).toHaveLength(0);
		});
	});

	describe('an update hook mapping its rows with mapUpdateRows', () => {
		it('cancels one row without touching its siblings', async () => {
			tracker.on.update('test').response(1);
			tracker.on.select('test').response([{ id: 1 }, { id: 2 }]);

			vi.spyOn(emitter, 'emitFilter').mockImplementationOnce(
				async (_event, payload: any) => {
					return mapUpdateRows(payload, (data, key) => {
						return key === 1
							? null
							: data;
					});
				},
			);

			const keys = await new ItemsService('test', { knex: db, schema: shapesSchema })
				.updateMany([1, 2], { name: 'after' }, {
				allowFilterCancel: true,
			});

			expect(keys).toEqual([null, 2]);
			expect(tracker.history.update[0]!.bindings).toEqual(['after', 2]);
		});

		it('answers a null per row when every row is cancelled', async () => {
			tracker.on.update('test').response(1);

			vi.spyOn(emitter, 'emitFilter').mockImplementationOnce(
				async (_event, payload: any) => {
					return mapUpdateRows(payload, () => null);
				},
			);

			const keys = await new ItemsService('test', { knex: db, schema: shapesSchema })
				.updateMany([1, 2], { name: 'after' }, {
				allowFilterCancel: true,
			});

			expect(keys).toEqual([null, null]);
			expect(tracker.history.update).toHaveLength(0);
		});

		it('refuses a row cancel the caller did not opt into', async () => {
			tracker.on.update('test').response(1);

			vi.spyOn(emitter, 'emitFilter').mockImplementationOnce(
				async (_event, payload: any) => {
					return mapUpdateRows(payload, (data, key) => {
						return key === 1
							? null
							: data;
					});
				},
			);

			await expect(
				new ItemsService('test', { knex: db, schema: shapesSchema })
					.updateMany([1, 2], { name: 'after' }),
			).rejects.toMatchObject({
				message:
					'Invalid payload. A filter hook cancelled a row of the update, but this '
					+ 'operation requires it.',
			});

			expect(tracker.history.update).toHaveLength(0);
		});

		it('splits off the row it rewrote and answers in the caller order', async () => {
			vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

			tracker.on.update('test').response(1);
			tracker.on.select('test').response([{ id: 1 }, { id: 2 }, { id: 3 }]);

			vi.spyOn(emitter, 'emitFilter').mockImplementationOnce(
				async (_event, payload: any) => {
					return mapUpdateRows(payload, (data, key) => {
						return key === 2
							? { name: 'rewritten' }
							: data;
					});
				},
			);

			const answeredKeys = await new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
			})
				.updateMany([1, 2, 3], { name: 'after' });

			expect(answeredKeys).toEqual([1, 2, 3]);
			expect(tracker.history.update).toHaveLength(2);
			expect(tracker.history.update[0]!.bindings).toEqual(['after', 1, 3]);
			expect(tracker.history.update[1]!.bindings).toEqual(['rewritten', 2]);
		});

		it(oneLine`
			answers the key of a row it took over, writing only the others
		`, async () => {
			tracker.on.update('test').response(1);
			tracker.on.select('test').response([{ id: 2 }]);

			vi.spyOn(emitter, 'emitFilter').mockImplementationOnce(
				async (_event, payload: any) => {
					return mapUpdateRows(payload, (data, key) => {
						return key === 1
							? key
							: data;
					});
				},
			);

			const answeredKeys = await new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
			})
				.updateMany([1, 2], { name: 'after' });

			expect(answeredKeys).toEqual([1, 2]);
			expect(tracker.history.update).toHaveLength(1);
			expect(tracker.history.update[0]!.bindings).toEqual(['after', 2]);
		});

		it('writes nothing when it takes every row over', async () => {
			tracker.on.update('test').response(1);

			vi.spyOn(emitter, 'emitFilter').mockImplementationOnce(
				async (_event, payload: any) => {
					return mapUpdateRows(payload, (_data, key) => key);
				},
			);

			const updatedKey = await new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
			})
				.updateOne(1, { name: 'after' });

			expect(updatedKey).toEqual(1);
			expect(tracker.history.update).toHaveLength(0);
		});

		it('emits no update action when it takes every row over', async () => {
			tracker.on.update('test').response(1);

			vi.spyOn(emitter, 'emitFilter').mockImplementationOnce(
				async (_event, payload: any) => {
					return mapUpdateRows(payload, (_data, key) => key);
				},
			);

			const actionSpy = vi.spyOn(emitter, 'emitAction');

			await new ItemsService('test', { knex: db, schema: shapesSchema })
				.updateMany([1, 2], { name: 'after' });

			expect(actionSpy.mock.calls).toEqual([]);
		});

		it('refuses a key both taken over and left in a group', async () => {
			tracker.on.update('test').response(1);

			vi.spyOn(emitter, 'emitFilter').mockResolvedValue([
				{ data: { name: 'after' }, keys: [1] },
				{ key: 1 },
			]);

			await expect(
				new ItemsService('test', { knex: db, schema: shapesSchema })
					.updateMany([1], { name: 'after' }),
			).rejects.toMatchObject({
				message:
					'Invalid payload. A "items.update" filter hook took row 1 over as '
					+ '{ key } but also left it in a { data, keys } group; answer each row '
					+ 'one way.',
			});

			expect(tracker.history.update).toHaveLength(0);
		});

		it(oneLine`
			refuses a key both taken over and left in a group when a repeated
			row's last change wins
		`, async () => {
			tracker.on.update('test').response(1);

			vi.spyOn(emitter, 'emitFilter').mockResolvedValue([
				{ data: { name: 'after' }, keys: [1] },
				{ key: 1 },
			]);

			await expect(
				new ItemsService('test', { knex: db, schema: shapesSchema })
					.updateBatch(
						[{ id: 1, name: 'first' }, { id: 1, name: 'after' }],
						{ onRepeatedPk: 'lastWins' },
					),
			).rejects.toMatchObject({
				message:
					'Invalid payload. A "items.update" filter hook took row 1 over as '
					+ '{ key } but also left it in a { data, keys } group; answer each row '
					+ 'one way.',
			});

			expect(tracker.history.update).toHaveLength(0);
		});

		it('creates a nested owner once for the rows it left equal', async () => {
			const nestedSchema = new SchemaBuilder()
				.collection('parent', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.collection('child', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('owner').m2o('parent');
				})
				.build();

			tracker.on.insert('parent').response([1]);
			tracker.on.update('child').response(1);

			vi.spyOn(emitter, 'emitFilter').mockImplementation(
				async (event, payload: any) => {
					if (!event.includes('child.items.update')) {
						return payload;
					}

					return mapUpdateRows(payload, (data, key) => {
						return key === 2
							? { name: 'rewritten' }
							: data;
					});
				},
			);

			await new ItemsService('child', { knex: db, schema: nestedSchema })
				.updateMany([1, 2, 3], { name: 'after', owner: { name: 'owner' } });

			expect(tracker.history.insert).toHaveLength(1);
			expect(tracker.history.update).toHaveLength(2);
			expect(tracker.history.update[0]!.bindings).toEqual(['after', 1, 1, 3]);
			expect(tracker.history.update[1]!.bindings).toEqual(['rewritten', 2]);
		});
	});

	describe('items.create fires once per create', () => {
		it('emits the grouped events once', async () => {
			vi.mocked(getDatabaseClient).mockReturnValue('postgres');
			tracker.on.insert('test').response([{ id: 1 }, { id: 2 }]);

			const filterSpy = vi.spyOn(emitter, 'emitFilter');
			const actionSpy = vi.spyOn(emitter, 'emitAction');

			await new ItemsService('test', { knex: db, schema: shapesSchema })
				.createMany([{ name: 'a' }, { name: 'b' }]);

			// The insert writes each row's key into the data afterwards.
			expect(filterSpy.mock.calls).toEqual([
				[
					['items.create', 'test.items.create'],
					[{ data: { id: 1, name: 'a' } }, { data: { id: 2, name: 'b' } }],
					{ collection: 'test' },
					expect.anything(),
				],
			]);

			expect(actionSpy.mock.calls).toEqual([
				[
					['items.create', 'test.items.create'],
					{
						payload: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }],
						keys: [1, 2],
						collection: 'test',
					},
					expect.anything(),
				],
			]);
		});

		it('inserts once for a row pointed sameRowAs an earlier one', async () => {
			tracker.on.insert('test').response([1]);

			const collapseTwin = async (entries: any) => {
				return [entries[0], { sameRowAs: 0 }];
			};

			emitter.onFilter('test.items.create', collapseTwin);

			try {
				const keys = await new ItemsService('test', {
					knex: db,
					schema: shapesSchema,
				}).createMany([
					{ name: 'a' },
					{ name: 'a' },
				]);

				expect(keys).toEqual([1, 1]);
				expect(tracker.history.insert).toHaveLength(1);
			}
			finally {
				emitter.offFilter('test.items.create', collapseTwin);
			}
		});

		it('answers a { key } entry with that key and inserts the others', async () => {
			tracker.on.insert('test').response([1]);

			const answerStored = async (entries: any) => {
				return [{ key: 9 }, entries[1]];
			};

			emitter.onFilter('test.items.create', answerStored);

			try {
				const keys = await new ItemsService('test', {
					knex: db,
					schema: shapesSchema,
				}).createMany([
					{ name: 'a' },
					{ name: 'b' },
				]);

				expect(keys).toEqual([9, 1]);
				expect(tracker.history.insert).toHaveLength(1);
			}
			finally {
				emitter.offFilter('test.items.create', answerStored);
			}
		});

		it('answers null for a row pointed sameRowAs a cancelled one', async () => {
			tracker.on.insert('test').response([1]);

			const cancelBoth = async () => {
				return [null, { sameRowAs: 0 }];
			};

			emitter.onFilter('test.items.create', cancelBoth);

			const actionSpy = vi.spyOn(emitter, 'emitAction');

			try {
				const keys = await new ItemsService('test', {
					knex: db,
					schema: shapesSchema,
				}).createMany(
					[{ name: 'a' }, { name: 'a' }],
					{ allowFilterCancel: true },
				);

				expect(keys).toEqual([null, null]);
				expect(tracker.history.insert).toHaveLength(0);
				expect(actionSpy).not.toHaveBeenCalled();
			}
			finally {
				emitter.offFilter('test.items.create', cancelBoth);
			}
		});

		it(oneLine`
			answers null for a row naming the key of a cancelled row it is pointed
			sameRowAs
		`, async () => {
			const cancelBoth = async () => {
				return [null, { sameRowAs: 0 }];
			};

			emitter.onFilter('test.items.create', cancelBoth);

			const actionSpy = vi.spyOn(emitter, 'emitAction');

			try {
				const keys = await new ItemsService('test', {
					knex: db,
					schema: shapesSchema,
				}).createMany(
					[{ id: 1, name: 'a' }, { id: '1', name: 'a' }],
					{ allowFilterCancel: true },
				);

				expect(keys).toEqual([null, null]);
				expect(tracker.history.insert).toHaveLength(0);
				expect(actionSpy).not.toHaveBeenCalled();
			}
			finally {
				emitter.offFilter('test.items.create', cancelBoth);
			}
		});

		it.each([
			[
				'a row of another key',
				[{ id: 1, name: 'a' }, { id: 2, name: 'a' }],
				[{ data: { id: 1, name: 'a' } }, { sameRowAs: 0 }],
				'Invalid payload. A filter hook answered row 1 of "test" as the same row '
				+ 'as row 0, but row 1 names the key 2 and row 0 the key 1.',
			],
			[
				'a row of a generated key',
				[{ name: 'a' }, { id: 2, name: 'a' }],
				[{ data: { name: 'a' } }, { sameRowAs: 0 }],
				'Invalid payload. A filter hook answered row 1 of "test" as the same row '
				+ 'as row 0, but row 1 names the key 2 and row 0 none.',
			],
			[
				'a row a hook cancelled',
				[{ id: 1, name: 'a' }, { id: 2, name: 'a' }],
				[null, { sameRowAs: 0 }],
				'Invalid payload. A filter hook answered row 1 of "test" as the same row '
				+ 'as row 0, but row 1 names the key 2 and row 0 the key 1, cancelled by '
				+ 'a hook.',
			],
			[
				'a keyless row a hook cancelled',
				[{ name: 'a' }, { id: 2, name: 'a' }],
				[null, { sameRowAs: 0 }],
				'Invalid payload. A filter hook answered row 1 of "test" as the same row '
				+ 'as row 0, but row 1 names the key 2 and row 0 none, cancelled by a '
				+ 'hook.',
			],
			[
				'a stored row of another key, through a twin',
				[{ name: 'a' }, { name: 'a' }, { id: 2, name: 'a' }],
				[{ key: 9 }, { sameRowAs: 0 }, { sameRowAs: 1 }],
				'Invalid payload. A filter hook answered row 2 of "test" as the same row '
				+ 'as row 0, but row 2 names the key 2 and row 0 the key 9.',
			],
		])(
			'refuses a row naming its key answered sameRowAs %s',
			async (_case, rows, answeredEntries, message) => {
				const answerTwins = async () => answeredEntries;

				emitter.onFilter('test.items.create', answerTwins);

				try {
					await expect(new ItemsService('test', {
						knex: db,
						schema: shapesSchema,
					}).createMany(rows)).rejects.toHaveProperty('message', message);

					expect(tracker.history.insert).toHaveLength(0);
				}
				finally {
					emitter.offFilter('test.items.create', answerTwins);
				}
			},
		);

		it(oneLine`
			answers a row naming its key sameRowAs a stored row of that key
		`, async () => {
			const answerStored = async () => {
				return [{ key: 9 }, { sameRowAs: 0 }, { sameRowAs: 1 }];
			};

			emitter.onFilter('test.items.create', answerStored);

			try {
				const keys = await new ItemsService('test', {
					knex: db,
					schema: shapesSchema,
				}).createMany([
					{ name: 'a' },
					{ id: 9, name: 'a' },
					{ id: 9, name: 'a' },
				]);

				expect(keys).toEqual([9, 9, 9]);
				expect(tracker.history.insert).toHaveLength(0);
			}
			finally {
				emitter.offFilter('test.items.create', answerStored);
			}
		});

		it(oneLine`
			answers a row naming its integer key as a string sameRowAs a stored row
			of that key
		`, async () => {
			const answerStored = async () => {
				return [{ key: 9 }, { sameRowAs: 0 }];
			};

			emitter.onFilter('test.items.create', answerStored);

			try {
				const keys = await new ItemsService('test', {
					knex: db,
					schema: shapesSchema,
				}).createMany([
					{ name: 'a' },
					{ id: '9', name: 'a' },
				]);

				expect(keys).toEqual([9, 9]);
				expect(tracker.history.insert).toHaveLength(0);
			}
			finally {
				emitter.offFilter('test.items.create', answerStored);
			}
		});

		it(oneLine`
			answers a row naming its uuid in another case sameRowAs a stored row of
			that uuid
		`, async () => {
			const answerStored = async () => {
				return [
					{ key: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' },
					{ sameRowAs: 0 },
				];
			};

			emitter.onFilter('uuid_coll.items.create', answerStored);

			try {
				const keys = await new ItemsService('uuid_coll', {
					knex: db,
					schema: shapesSchema,
				}).createMany([
					{ name: 'a' },
					{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'a' },
				]);

				expect(keys).toEqual([
					'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
					'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
				]);

				expect(tracker.history.insert).toHaveLength(0);
			}
			finally {
				emitter.offFilter('uuid_coll.items.create', answerStored);
			}
		});

		it.each([
			['a single payload', { data: { name: 'a' } }],
			['one entry short', [{ data: { name: 'a' } }]],
			['a sameRowAs pointing forward', [{ sameRowAs: 1 }, { sameRowAs: 0 }]],
			['a sameRowAs pointing at itself', [{ data: {} }, { sameRowAs: 1 }]],
			['an entry with two answers', [{ data: { name: 'a' }, key: 9 }, { key: 8 }]],
			['a bare primary key', [9, { key: 8 }]],
			[
				'a list carrying a property of its own',
				Object.assign([{ data: { name: 'a' } }, { data: { name: 'b' } }], {
					name: 'x',
				}),
			],
		])('refuses a grouped answer that is %s', async (_label, answer) => {
			tracker.on.insert('test').response([1]);

			const answerBadly = async () => {
				return answer;
			};

			emitter.onFilter('test.items.create', answerBadly);

			try {
				await expect(
					new ItemsService('test', { knex: db, schema: shapesSchema })
						.createMany([{ name: 'a' }, { name: 'b' }]),
				).rejects.toThrow(InvalidPayloadError);

				expect(tracker.history.insert).toHaveLength(0);
			}
			finally {
				emitter.offFilter('test.items.create', answerBadly);
			}
		});
	});

	describe('a create hook mapping its rows with mapCreateRows', () => {
		it('takes a row over with the key it returns', async () => {
			tracker.on.insert('test').response([1]);

			const takeOverStored = (entries: (CreateEntry | null)[]) => {
				return mapCreateRows(entries, (data) => {
					return data['name'] === 'stored'
						? 9
						: data;
				});
			};

			emitter.onFilter('test.items.create', takeOverStored);

			try {
				const answeredKeys = await new ItemsService('test', {
					knex: db,
					schema: shapesSchema,
				}).createMany([{ name: 'a' }, { name: 'stored' }]);

				expect(answeredKeys).toEqual([1, 9]);
				expect(tracker.history.insert).toHaveLength(1);
			}
			finally {
				emitter.offFilter('test.items.create', takeOverStored);
			}
		});

		it('cancels the row it returns null for', async () => {
			tracker.on.insert('test').response([1]);

			const cancelRefused = (entries: (CreateEntry | null)[]) => {
				return mapCreateRows(entries, (data) => {
					return data['name'] === 'refused'
						? null
						: data;
				});
			};

			emitter.onFilter('test.items.create', cancelRefused);

			try {
				const keys = await new ItemsService('test', {
					knex: db,
					schema: shapesSchema,
				}).createMany(
					[{ name: 'refused' }, { name: 'b' }],
					{ allowFilterCancel: true },
				);

				expect(keys).toEqual([null, 1]);
				expect(tracker.history.insert).toHaveLength(1);
			}
			finally {
				emitter.offFilter('test.items.create', cancelRefused);
			}
		});
	});

	describe('singletons', () => {
		it('readSingleton synthesizes defaults for an empty collection', async () => {
			tracker.on.select('settings').response([]);

			const service = new ItemsService('settings', { knex: db, schema: shapesSchema });
			const record = await service.readSingleton({ fields: ['*'] });

			expect(record).toEqual({ id: null, theme: 'auto' });
			expect(readMeta(record)?.scopedCacheFingerprints).toBeDefined();
		});

		it('readSingleton returns the existing record when present', async () => {
			tracker.on.select('settings').response([{ id: 1, theme: 'dark' }]);

			const service = new ItemsService('settings', { knex: db, schema: shapesSchema });
			const record = await service.readSingleton({ fields: ['*'] });

			expect(record).toEqual({ id: 1, theme: 'dark' });
		});

		it('upsertSingleton updates the existing singleton row', async () => {
			// The pre-read finds a row → updateOne path.
			tracker.on.select('settings').responseOnce([{ id: 1 }]);
			tracker.on.select('settings').response([{ id: 1, theme: 'dark' }]);
			tracker.on.update('settings').response(1);

			const service = new ItemsService('settings', { knex: db, schema: shapesSchema });
			const key = await service.upsertSingleton({ theme: 'dark' });

			expect(key).toBe(1);
		});

		it('upsertSingleton creates a row when the singleton is empty', async () => {
			// The pre-read finds nothing → createOne path.
			tracker.on.select('settings').response([]);
			tracker.on.insert('settings').response([1]);

			const service = new ItemsService('settings', { knex: db, schema: shapesSchema });
			const key = await service.upsertSingleton({ theme: 'dark' });

			expect(key).toBe(1);
		});
	});

	describe('accountability create/update run the permissions branches', () => {
		const accountability = { user: 'u1', role: 'r1', admin: false, app: true } as any;

		it('createOne with accountability runs processPayload', async () => {
			tracker.on.insert('test').response([1]);

			const service = new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
				accountability,
			});

			const key = await service.createOne({ name: 'x' });

			expect(key).toBe(1);
		});

		it(oneLine`
			updateMany with accountability runs validateAccess + processPayload
		`, async () => {
			tracker.on.select('test').response([{ id: 1, name: 'y' }]);
			tracker.on.update('test').response(1);

			const service = new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
				accountability,
			});

			const keys = await service.updateMany([1], { name: 'y' });

			expect(keys).toEqual([1]);
		});

		it('checks the update\'s access inside its transaction', async () => {
			tracker.on.select('test').response([{ id: 1, name: 'y' }]);
			tracker.on.update('test').response(1);

			await new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
				accountability,
			}).updateMany([1], { name: 'y' });

			expect(validateAccess).toHaveBeenCalledWith(expect.anything(), {
				schema: shapesSchema,
				knex: expect.objectContaining({ isTransaction: true }),
			});
		});

		it('checks the delete\'s access inside its transaction', async () => {
			tracker.on.delete('test').response(1);

			await new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
				accountability,
			}).deleteMany([1]);

			expect(validateAccess).toHaveBeenCalledWith(expect.anything(), {
				knex: expect.objectContaining({ isTransaction: true }),
				schema: shapesSchema,
			});
		});

		it('judges an update with the value its preset sets', async () => {
			tracker.on.select('test').response([{ id: 1, name: 'y' }]);
			tracker.on.update('test').response(1);

			vi.mocked(processPayload).mockResolvedValueOnce({ name: 'preset' });

			const judgedGroups = vi.spyOn(
				ItemsService.prototype as any,
				'validateGroupsToUpdate',
			);

			await new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
				accountability,
			}).updateMany([1], { name: 'y' });

			expect(judgedGroups).toHaveBeenCalledWith(
				[{ keys: [1], data: { name: 'preset' } }],
				expect.anything(),
			);

			expect(processPayload).toHaveBeenCalledOnce();
		});

		it('refuses an update the caller may not make before judging it', async () => {
			vi.spyOn(ItemsService.prototype as any, 'validateGroupsToUpdate')
				.mockRejectedValueOnce(new InvalidPayloadError({ reason: 'judged' }));

			vi.mocked(validateAccess).mockRejectedValueOnce(new ForbiddenError());

			await expect(new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
				accountability,
			}).updateMany([1], { name: 'y' }))
				.rejects
				.toStrictEqual(new ForbiddenError());
		});

		it('checks a row sent twice with one change once', async () => {
			tracker.on.select('test').response([{ id: 1, name: 'y' }]);
			tracker.on.update('test').response(1);
			vi.mocked(validateAccess).mockClear();

			const service = new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
				accountability,
			});

			const answeredKeys = await service.updateBatch(
				[
					{ id: 1, name: 'y' },
					{ id: 1, name: 'y' },
				],
				{ onRepeatedPk: 'lastWins' },
			);

			expect(answeredKeys).toEqual([1, 1]);

			expect(vi.mocked(validateAccess).mock.calls).toEqual([
				[
					expect.objectContaining({ action: 'update', primaryKeys: [1] }),
					expect.anything(),
				],
			]);
		});
	});

	describe(oneLine`
		onRequireUserIntegrityCheck callback bubbles the flags up instead of validating
	`, () => {
		const onRequireUserIntegrityCheck = vi.fn();
		const flags = UserIntegrityCheckFlag.All;

		afterEach(() => {
			onRequireUserIntegrityCheck.mockClear();
		});

		it('createMany defers to the callback', async () => {
			tracker.on.insert('test').response([1]);

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			await service.createMany([{ name: 'x' }], {
				userIntegrityCheckFlags: flags,
				onRequireUserIntegrityCheck,
			});

			expect(onRequireUserIntegrityCheck).toHaveBeenCalledWith(flags);
		});

		it('updateMany defers to the callback', async () => {
			tracker.on.update('test').response(1);

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			await service.updateMany([1], { name: 'y' }, {
				userIntegrityCheckFlags: flags,
				onRequireUserIntegrityCheck,
			});

			expect(onRequireUserIntegrityCheck).toHaveBeenCalledWith(flags);
		});

		it('deleteMany defers to the callback', async () => {
			tracker.on.delete('test').response(1);

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			await service.deleteMany([1], {
				userIntegrityCheckFlags: flags,
				onRequireUserIntegrityCheck,
			});

			expect(onRequireUserIntegrityCheck).toHaveBeenCalledWith(flags);
		});

		it('updateBatch defers to the callback', async () => {
			tracker.on.update('test').response(1);

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			await service.updateBatch([{ id: 1, name: 'y' }], {
				userIntegrityCheckFlags: flags,
				onRequireUserIntegrityCheck,
			});

			expect(onRequireUserIntegrityCheck).toHaveBeenCalledWith(flags);
		});
	});

	describe('misc reachable branches', () => {
		it('updateBatch throws when a batched item misses its primary key', async () => {
			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			await expect(service.updateBatch([{ name: 'no-pk' }])).rejects.toThrow(/misses primary key/);
		});

		it('upsertOne updates when the primary key already exists', async () => {
			tracker.on.select('test').response([{ id: 1 }]);
			tracker.on.update('test').response(1);

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });
			const key = await service.upsertOne({ id: 1, name: 'y' });

			expect(key).toBe(1);
		});

		it('updateBatch refuses a payload that is not a list', async () => {
			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			// A list is the whole contract of updateBatch, and it is checked before a
			// transaction opens. Only a caller inside the process can get this wrong:
			// the controller reaches updateBatch precisely because the body IS an array.
			await expect(service.updateBatch('not a list' as any)).rejects.toThrow(
				/array of items/,
			);
		});

		it('updateMany answers a null per key when a filter cancels', async () => {
			const filterSpy = vi.spyOn(emitter, 'emitFilter').mockResolvedValue(null);

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			// Index-aligned like the cancelled create above: three keys in, three
			// nulls out, so a caller can still tell which of its keys went nowhere.
			const result = await service.updateMany([1, 2, 3], { name: 'y' }, {
				allowFilterCancel: true,
			});

			expect(result).toEqual([null, null, null]);

			filterSpy.mockRestore();
		});

		it('updateMany translates a DB error raised by the UPDATE', async () => {
			tracker.on.update('test').simulateError('boom');

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });

			await expect(service.updateMany([1], { name: 'y' })).rejects.toThrow();
		});

		it('readByQuery honours an explicit stripNonRequested=false', async () => {
			tracker.on.select('test').response([{ id: 1, name: 'a' }]);

			const service = new ItemsService('test', { knex: db, schema: shapesSchema });
			const result = await service.readByQuery({}, { stripNonRequested: false });

			expect(result).toEqual([{ id: 1, name: 'a' }]);
		});
	});

	describe('branches no route reaches', () => {
		it('names the primary key a mysql duplicate reports as PRIMARY', async () => {
			vi.mocked(getDatabaseClient).mockReturnValue('mysql');

			tracker.on.insert('test').simulateError(Object.assign(
				new Error('duplicate'),
				{
					code: 'ER_DUP_ENTRY',
					sqlMessage: 'Duplicate entry \'1\' for key \'PRIMARY\'',
				},
			));

			const service = new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
			});

			try {
				const error = await service.createOne({ id: 1, name: 'a' })
					.catch((createError) => createError);

				expect(error).toBeInstanceOf(RecordNotUniqueError);

				// mysql names no field for PRIMARY, so the translator reads no value;
				// the create names the field afterwards.
				expect(error.extensions).toEqual({
					collection: null,
					field: 'id',
					value: null,
				});
			}
			finally {
				vi.mocked(getDatabaseClient).mockReturnValue('postgres');
			}
		});

		it('keeps the field a mysql duplicate on a unique index names', async () => {
			vi.mocked(getDatabaseClient).mockReturnValue('mysql');

			tracker.on.insert('test').simulateError(Object.assign(
				new Error('duplicate'),
				{
					code: 'ER_DUP_ENTRY',
					sqlMessage: 'Duplicate entry \'a\' for key \'test_name_unique\'',
				},
			));

			const service = new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
			});

			try {
				const error = await service.createOne({ name: 'a' })
					.catch((createError) => createError);

				expect(error).toBeInstanceOf(RecordNotUniqueError);

				expect(error.message).toBe(
					'Value "a" for field "name" in collection "test" has to be unique.',
				);

				expect(error.extensions).toEqual({
					collection: 'test',
					field: 'name',
					value: 'a',
					primaryKey: false,
				});
			}
			finally {
				vi.mocked(getDatabaseClient).mockReturnValue('postgres');
			}
		});

		it('names the value a filter hook wrote in a duplicate refusal', async () => {
			tracker.on.insert('test').simulateError(Object.assign(
				new Error('duplicate'),
				{
					code: '23505',
					table: 'test',
					detail: 'Key (name)=(TAKEN) already exists.',
				},
			));

			const upperCaseName = (entries: { data: { name: string } }[]) => {
				return entries.map(({ data }) => {
					return { data: { ...data, name: data.name.toUpperCase() } };
				});
			};

			emitter.onFilter('items.create', upperCaseName);

			try {
				const error = await new ItemsService('test', {
					knex: db,
					schema: shapesSchema,
				})
					.createOne({ name: 'taken' })
					.catch((createError) => createError);

				expect(error.message).toBe(
					'Value "TAKEN" for field "name" in collection "test" has to be unique.',
				);
			}
			finally {
				emitter.offFilter('items.create', upperCaseName);
			}
		});

		it('refuses an empty string primary key before the insert', async () => {
			await expect(new ItemsService('code_coll', {
				knex: db,
				schema: shapesSchema,
			}).createOne({ code: '', name: 'a' })).rejects.toEqual(
				new InvalidPayloadError({
					reason: 'Primary key of code_coll can\'t be empty',
				}),
			);

			expect(tracker.history.all).toEqual([]);
		});

		it('refuses a select resolving null, which no real driver answers', async () => {
			tracker.on.select('test').response(null);

			await expect(new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
			}).readByQuery({})).rejects.toThrow(
				new ForbiddenError(),
			);
		});

		it(oneLine`
			hands the read action the default database when the service was built
			without one
		`, async () => {
			vi.mocked(getDatabase).mockReturnValue(db);
			tracker.on.select('test').response([{ id: 1, name: 'a' }]);

			const readAction = vi.fn();

			emitter.onAction('test.items.read', readAction);

			try {
				await new ItemsService('test', { schema: shapesSchema })
					.readByQuery({});

				expect(readAction).toHaveBeenCalledWith(
					expect.anything(),
					expect.objectContaining({ database: db }),
				);
			}
			finally {
				emitter.offAction('test.items.read', readAction);
				vi.mocked(getDatabase).mockReset();
			}
		});

		it('gives readOne an empty meta when readByQuery returns none', async () => {
			const service = new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
			});

			service.readByQuery = vi.fn(async () => [{ id: 1, name: 'a' }]) as any;

			const record = await service.readOne(1);

			expect(record).toEqual({ id: 1, name: 'a' });
			expect(readMeta(record)).toEqual({ scopedCacheFingerprints: [] });
		});

		it(oneLine`
			gives readSingleton's defaults an empty meta when readByQuery returns
			none
		`, async () => {
			const service = new ItemsService('settings', {
				knex: db,
				schema: shapesSchema,
			});

			service.readByQuery = vi.fn(async () => []) as any;

			const record = await service.readSingleton({ fields: ['*'] });

			expect(record).toEqual({ id: null, theme: 'auto' });
			expect(readMeta(record)).toEqual({ scopedCacheFingerprints: [] });
		});

		it('refuses a group carrying no data before writing', async () => {
			const error = await new ItemsService('test', {
				knex: db,
				schema: shapesSchema,
			})
				.updateGroups([{ keys: [1], data: null as any }])
				.catch((updateError) => updateError);

			expect(error).toBeInstanceOf(InvalidPayloadError);

			expect(error.message).toEqual(
				'Invalid payload. Each update group needs a "data" object.',
			);

			expect(tracker.history.update).toEqual([]);
		});

		it(oneLine`
			purges the collection whole when the re-read after an update fails
		`, async () => {
			tracker.on.update('test').response(1);

			vi.spyOn(ItemScopedCacheService.prototype, 'snapshot')
				.mockResolvedValueOnce({ canResolveSlicesFromRows: true, rows: [] })
				.mockResolvedValueOnce({ canResolveSlicesFromRows: true, rows: [] })
				.mockRejectedValueOnce(new Error('transaction aborted'));

			const purgeSpy = vi.spyOn(ItemScopedCacheService.prototype, 'purge');

			await new ItemsService('test', { knex: db, schema: shapesSchema })
				.updateMany([1], { name: 'y' });

			expect(purgeSpy).toHaveBeenCalledExactlyOnceWith(
				null,
				expect.anything(),
				[],
				{ includeBareFingerprint: true, rows: undefined },
			);
		});

		it('refuses a read whose hook answers with an object', async () => {
			const trackedSchema = new SchemaBuilder()
				.collection('tracked', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build();

			const answerAnObject = () => ({ id: 1, name: 'hooked' });

			tracker.on.select('tracked').response([{ id: 1, name: 'after' }]);
			emitter.onFilter('tracked.items.read', answerAnObject);

			try {
				await expect(new ItemsService('tracked', {
					knex: db,
					schema: trackedSchema,
				}).readByQuery({})).rejects.toStrictEqual(new Error(
					'A read filter on "tracked" answered with object instead of the'
					+ ' list of items it was given.',
				));
			}
			finally {
				emitter.offFilter('tracked.items.read', answerAnObject);
			}
		});

		it('refuses a read whose hook answers with null', async () => {
			const trackedSchema = new SchemaBuilder()
				.collection('tracked', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build();

			const answerNull = () => null;

			tracker.on.select('tracked').response([{ id: 1, name: 'read' }]);
			emitter.onFilter('tracked.items.read', answerNull);

			try {
				await expect(new ItemsService('tracked', {
					knex: db,
					schema: trackedSchema,
				}).readByQuery({})).rejects.toStrictEqual(new Error(
					'A read filter on "tracked" answered with null instead of the'
					+ ' list of items it was given.',
				));
			}
			finally {
				emitter.offFilter('tracked.items.read', answerNull);
			}
		});
	});

	describe('auto-derived scoped-cache paths', () => {
		const pathSchema = new SchemaBuilder()
			.collection('sub', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('item').m2o('item');
			})
			.collection('item', (c) => {
				c.field('id').id();
				c.field('owner').m2o('owner');
			})
			.collection('owner', (c) => {
				c.field('id').id();
			})
			.build();

		// SchemaBuilder can't set scoped_cache_fields, so inject them. `item` is an M2O
		// whose target scopes `owner`, so a 2-hop `item.owner` path auto-composes; the
		// explicit `item.owner` dedups against it; `name.foo` has a scalar head so it
		// resolves to null and drops to the bare pin.
		pathSchema.collections['sub']!.scopedCacheFields = [
			'item',
			'item.owner',
			'name.foo',
		];

		pathSchema.collections['item']!.scopedCacheFields = ['owner'];

		it('readByQuery resolves M2O paths, drops scalar heads', async () => {
			tracker.on.select('sub').response([{ id: 1, name: 'a', item: 10 }]);

			const service = new ItemsService('sub', { knex: db, schema: pathSchema });
			const result = await service.readByQuery({ fields: ['*'] });

			expect(readMeta(result)?.scopedCacheFingerprints).toBeDefined();
		});
	});

	describe('the nested collections of a read', () => {
		const nestedSchema = new SchemaBuilder()
			.collection('owner', (c) => {
				c.field('id').id();
				c.field('space').string();
			})
			.collection('owned_item', (c) => {
				c.field('id').id();
				c.field('label').string();
				c.field('owner').m2o('owner');
				c.field('owned_sub_items').o2m('owned_sub_item', 'owned_item');
			})
			.collection('owned_sub_item', (c) => {
				c.field('id').id();
				c.field('owned_item').m2o('owned_item');
			})
			.build();

		// The read path only builds pins — writing them is respond.ts's job — so naming
		// a Redis config is enough to reach it, with no client involved.
		beforeEach(() => {
			env['CACHE_AUTO_PURGE_MODE'] = 'scoped';
			env['CACHE_STORE'] = 'redis';
			env['REDIS_ENABLED'] = true;
			// `run-ast` pages a to-many until a batch comes back short, and an
			// unset size compares every length as under it — an endless loop.
			env['RELATIONAL_BATCH_SIZE'] = 250;
		});

		afterEach(() => {
			delete env['CACHE_AUTO_PURGE_MODE'];
			delete env['CACHE_STORE'];
			delete env['REDIS_ENABLED'];
			delete env['RELATIONAL_BATCH_SIZE'];
		});

		it('pins every collection it read, even when no row came back', async () => {
			// `run-ast` returns early on an empty result, before the hook the pins are
			// read from. The field map does not come from that hook — it is derived
			// from the AST — and a read matching nothing must still be purgeable.
			tracker.on.select('owned_item').response([]);

			const result = await new ItemsService('owned_item', {
				knex: db,
				schema: nestedSchema,
			}).readByQuery({
				fields: ['label', 'owner.space'],
			});

			expect(result).toEqual([]);

			const pinned = scopedCachePinKeys(
				readMeta(result)?.scopedCacheFingerprints ?? [],
			);

			// Nothing was nested, so nothing is pinned — but both collections the read
			// touched have to carry the bare slice a write to them drops.
			expect(pinned).toContain('owned_item');
			expect(pinned).toContain('owner');
		});

		it('pins an M2O parent by the key the response nested', async () => {
			tracker.on.select('owned_item').response([
				{ id: 1, label: 'a', owner: 100 },
			]);

			tracker.on.select('owner').response([{ id: 100, space: 's' }]);

			const result = await new ItemsService('owned_item', {
				knex: db,
				schema: nestedSchema,
			}).readByQuery({
				fields: ['id', 'label', 'owner.id', 'owner.space'],
			});

			const pinned = scopedCachePinKeys(
				readMeta(result)?.scopedCacheFingerprints ?? [],
			);

			expect(pinned).toContain('owner:id=100');

			// The regression this exists for: a bare slice beside the pin would make any
			// write to any owner drop the read, which is what the pin is here to stop.
			expect(pinned).not.toContain('owner');

			// The root keeps its bare slice — its filter bounds nothing.
			expect(pinned).toContain('owned_item');
		});

		it(oneLine`
			pins the parent key the caller never asked for, and still strips it
		`, async () => {
			// The pin reads a key `run-ast` injected for the nesting; the response must
			// not keep it. Requesting `owner.id` would hide a strip that never ran.
			// The root query names `owner` as a column, so the parent matcher would
			// claim it — register the root ahead of it.
			tracker.on.select('owned_item').response([
				{ id: 1, label: 'a', owner: 100 },
			]);

			tracker.on.select('owner').response([{ id: 100, space: 's' }]);

			const result = await new ItemsService('owned_item', {
				knex: db,
				schema: nestedSchema,
			}).readByQuery({ fields: ['label', 'owner.space'] });

			expect(scopedCachePinKeys(
				readMeta(result)?.scopedCacheFingerprints ?? [],
			)).toContain('owner:id=100');

			expect(result).toEqual([{ label: 'a', owner: { space: 's' } }]);
		});

		it('leaves a value-pinned root without its bare slice', async () => {
			// The bare slice is what any write to the collection drops, so emitting it
			// beside the root's own slices would undo the root pin entirely.
			tracker.on.select('owned_item').response([{ id: 1, label: 'a' }]);

			const result = await new ItemsService('owned_item', {
				knex: db,
				schema: nestedSchema,
			}).readByQuery({
				fields: ['id', 'label'],
				filter: { id: { _eq: 1 } },
			});

			const pinned = scopedCachePinKeys(
				readMeta(result)?.scopedCacheFingerprints ?? [],
			);

			expect(pinned).toContain('owned_item:id=1');
			expect(pinned).not.toContain('owned_item');
		});

		it('keeps a collection it reached across a to-many hop bare', async () => {
			// The child's query names `owned_item` as its WHERE column, so the parent
			// matcher would claim it first — register the narrower table ahead of it.
			tracker.on.select('owned_sub_item').response([
				{ id: 7, owned_item: 1 },
			]);

			tracker.on.select('owned_item').response([
				{ id: 1, label: 'a', owner: 100 },
			]);

			const result = await new ItemsService('owned_item', {
				knex: db,
				schema: nestedSchema,
			}).readByQuery({
				fields: ['id', 'label', 'owned_sub_items.id'],
			});

			const pinned = scopedCachePinKeys(
				readMeta(result)?.scopedCacheFingerprints ?? [],
			);

			expect(pinned).toContain('owned_sub_item');
			expect(pinned).not.toContain('owned_sub_item:id=7');
		});
	});
});


describe('Services / Items / purgeScopedCache', () => {
	let db: Knex;

	beforeAll(() => {
		db = knex.default({ client: MockClient });
	});

	beforeEach(() => {
		vi.mocked(purgeScopedCache).mockClear();
	});

	// Public callers reach the purge through `shouldClearCache`, which already rules a
	// null cache out — so the guard below it is only reachable from the method itself.
	it('skips the purge when the service has no cache', async () => {
		const service = new ItemsService('test', { knex: db, schema });

		service.scopedCache['cache'] = null;

		await service.scopedCache.purge([
			{ collection: 'test' },
		]);

		expect(purgeScopedCache).not.toHaveBeenCalled();
	});

	it('purges the collection when the service has a cache', async () => {
		const service = new ItemsService('test', { knex: db, schema });

		await service.scopedCache.purge([
			{ collection: 'test' },
		]);

		expect(purgeScopedCache).toHaveBeenCalledWith(
			service.cache,
			'test',
			[{ collection: 'test' }],
			expect.anything(),
			// A purge shown no rows carries none of their narrowing and sweeps its
			// pins whole, as it did before composite pins. The declared list is the
			// hooks' channel, and this purge answers for no hook.
			{ declaredFingerprints: [], changedCollections: [] },
		);
	});
});

describe('Services / Items / a failed mutation on the caller\'s transaction', () => {
	let db: Knex;
	let tracker: Tracker;

	beforeAll(() => {
		db = knex.default({ client: MockClient });
		tracker = createTracker(db);
	});

	beforeEach(() => {
		vi.mocked(purgeScopedCache).mockClear();
		// A failed write purges on the database `getDatabase()` returns.
		vi.mocked(getDatabase).mockReturnValue(db);
		tracker.on.select('test').response([]);
	});

	afterEach(() => {
		vi.mocked(getDatabase).mockReset();
		tracker.reset();
	});

	it(oneLine`
		purges what an update hook declared before throwing, though the caller's
		transaction rolls back
	`, async () => {
		const declareThenThrow = (_groups: unknown, _meta: unknown, context: any) => {
			context.scopedCache.purgeBy({ collection: 'test' });

			throw new Error('refused by the hook');
		};

		emitter.onFilter('items.update', declareThenThrow);

		try {
			await expect(transaction(db, async (callerTrx) => {
				await new ItemsService('test', { knex: callerTrx, schema })
					.updateMany([1], { name: 'Test' });
			})).rejects.toThrow(new Error('refused by the hook'));

			expect(purgeScopedCache).toHaveBeenCalledExactlyOnceWith(
				{ clear: expect.any(Function), delete: expect.any(Function) },
				'test',
				[],
				expect.anything(),
				{
					declaredFingerprints: [{ collection: 'test' }],
					changedCollections: [],
					includeBareFingerprint: false,
				},
			);
		}
		finally {
			emitter.offFilter('items.update', declareThenThrow);
		}
	});

	it(oneLine`
		purges the collection whole when an update hook's answer is refused, though
		the caller's transaction rolls back
	`, async () => {
		const answerTwice = () => [{ key: 1 }, { key: 1 }];

		emitter.onFilter('items.update', answerTwice);

		try {
			await expect(transaction(db, async (callerTrx) => {
				await new ItemsService('test', { knex: callerTrx, schema })
					.updateMany([1], { name: 'Test' });
			})).rejects.toThrow(new InvalidPayloadError({
				reason: 'A "items.update" filter hook answered with row 1 more than once',
			}));

			expect(purgeScopedCache).toHaveBeenCalledExactlyOnceWith(
				{ clear: expect.any(Function), delete: expect.any(Function) },
				'test',
				null,
				expect.anything(),
				{ scopedCachePurgeId: expect.any(String) },
			);
		}
		finally {
			emitter.offFilter('items.update', answerTwice);
		}
	});

	it(oneLine`
		purges the collection whole when an update fails after its hook took a row
		over, though the caller's transaction rolls back
	`, async () => {
		const takeOverSecond = (groups: UpdateGroup[]) => [...groups, { key: 2 }];

		tracker.on.update('test').simulateError('write refused');
		emitter.onFilter('items.update', takeOverSecond);

		try {
			await expect(transaction(db, async (callerTrx) => {
				await new ItemsService('test', { knex: callerTrx, schema })
					.updateMany([1], { name: 'Test' });
			})).rejects.toThrow(new Error(
				`update "test" set "name" = 'Test' where "id" in (1) - write refused`,
			));

			expect(purgeScopedCache).toHaveBeenCalledExactlyOnceWith(
				{ clear: expect.any(Function), delete: expect.any(Function) },
				'test',
				null,
				expect.anything(),
				{ scopedCachePurgeId: expect.any(String) },
			);
		}
		finally {
			emitter.offFilter('items.update', takeOverSecond);
		}
	});

	it(oneLine`
		purges the collection whole when a create fails after its hook took a row
		over, though the caller's transaction rolls back
	`, async () => {
		const takeOverFirst = (entries: (CreateEntry | null)[]) => {
			return mapCreateRows(entries, (payload) => {
				if (payload['name'] !== 'take-over') {
					return payload;
				}

				return 1;
			});
		};

		tracker.on.insert('test').simulateError('duplicate key');
		emitter.onFilter('items.create', takeOverFirst);

		try {
			await expect(transaction(db, async (callerTrx) => {
				await new ItemsService('test', { knex: callerTrx, schema })
					.createMany([{ name: 'take-over' }, { id: 1, name: 'copy' }]);
			})).rejects.toThrow(new Error(
				`insert into "test" ("id", "name") values (1, 'copy') - duplicate key`,
			));

			expect(purgeScopedCache).toHaveBeenCalledExactlyOnceWith(
				{ clear: expect.any(Function), delete: expect.any(Function) },
				'test',
				null,
				expect.anything(),
				{ scopedCachePurgeId: expect.any(String) },
			);
		}
		finally {
			emitter.offFilter('items.create', takeOverFirst);
		}
	});

	it(oneLine`
		disableBatching purges the collection whole when a later row fails after a
		hook took an earlier row over
	`, async () => {
		const takeOverFirst = (entries: (CreateEntry | null)[]) => {
			return mapCreateRows(entries, (payload) => {
				if (payload['name'] !== 'take-over') {
					return payload;
				}

				return 1;
			});
		};

		tracker.on.insert('test').simulateError('duplicate key');
		emitter.onFilter('items.create', takeOverFirst);

		try {
			await expect(new ItemsService('test', { knex: db, schema }).createMany([
				{ name: 'take-over' },
				{ id: 1, name: 'copy' },
			], { mutationBatching: 'disableBatching' })).rejects.toThrow(new Error(
				`insert into "test" ("id", "name") values (1, 'copy') - duplicate key`,
			));

			expect(purgeScopedCache).toHaveBeenCalledExactlyOnceWith(
				{ clear: expect.any(Function), delete: expect.any(Function) },
				'test',
				null,
				expect.anything(),
				{ scopedCachePurgeId: expect.any(String) },
			);
		}
		finally {
			emitter.offFilter('items.create', takeOverFirst);
		}
	});

	it(oneLine`
		disableBatching purges the collection whole when a later group fails after a
		hook took a row over in an earlier group
	`, async () => {
		const takeOverThird = (groups: UpdateGroup[]) => {
			return groups[0]?.keys?.[0] === 1
				? [...groups, { key: 3 }]
				: groups;
		};

		tracker.on.update('test').responseOnce(1);
		tracker.on.update('test').simulateError('write refused');
		emitter.onFilter('items.update', takeOverThird);

		try {
			await expect(new ItemsService('test', { knex: db, schema }).updateBatch([
				{ id: 1, name: 'uno' },
				{ id: 2, name: 'dos' },
			], { mutationBatching: 'disableBatching' })).rejects.toThrow(new Error(
				`update "test" set "name" = 'dos' where "id" in (2) - write refused`,
			));

			expect(purgeScopedCache).toHaveBeenCalledExactlyOnceWith(
				{ clear: expect.any(Function), delete: expect.any(Function) },
				'test',
				null,
				expect.anything(),
				{ scopedCachePurgeId: expect.any(String) },
			);
		}
		finally {
			emitter.offFilter('items.update', takeOverThird);
		}
	});

	it(oneLine`
		purges nothing when a failed create's only takeover was declared inert
	`, async () => {
		const takeOverInert = (
			entries: (CreateEntry | null)[],
			_meta: unknown,
			context: any,
		) => {
			return mapCreateRows(entries, (payload) => {
				if (payload['name'] !== 'take-over') {
					return payload;
				}

				context.scopedCache.skipPurgeFor(1);

				return 1;
			});
		};

		tracker.on.insert('test').simulateError('duplicate key');
		emitter.onFilter('items.create', takeOverInert);

		try {
			await expect(transaction(db, async (callerTrx) => {
				await new ItemsService('test', { knex: callerTrx, schema })
					.createMany([{ name: 'take-over' }, { id: 1, name: 'copy' }]);
			})).rejects.toThrow(new Error(
				`insert into "test" ("id", "name") values (1, 'copy') - duplicate key`,
			));

			expect(purgeScopedCache).not.toHaveBeenCalled();
		}
		finally {
			emitter.offFilter('items.create', takeOverInert);
		}
	});

	it(oneLine`
		leaves the global reads cached when a create's only takeover is inert and its
		hook declared a slice
	`, async () => {
		const takeOverInertDeclaring = (
			entries: (CreateEntry | null)[],
			_meta: unknown,
			context: any,
		) => {
			return mapCreateRows(entries, () => {
				context.scopedCache.skipPurgeFor(1);
				context.scopedCache.purgeBy({ collection: 'children' });

				return 1;
			});
		};

		emitter.onFilter('items.create', takeOverInertDeclaring);

		try {
			await new ItemsService('test', { knex: db, schema })
				.createMany([{ name: 'take-over' }]);

			expect(purgeScopedCache).toHaveBeenCalledExactlyOnceWith(
				{ clear: expect.any(Function), delete: expect.any(Function) },
				'test',
				[],
				expect.anything(),
				{
					declaredFingerprints: [{ collection: 'children' }],
					changedCollections: [],
					includeBareFingerprint: false,
				},
			);
		}
		finally {
			emitter.offFilter('items.create', takeOverInertDeclaring);
		}
	});
});

describe('Services / Items / a failed upsert on its own transaction', () => {
	let db: Knex;
	let tracker: Tracker;

	beforeAll(() => {
		db = knex.default({ client: MockClient });
		tracker = createTracker(db);
	});

	beforeEach(() => {
		vi.mocked(purgeScopedCache).mockClear();
	});

	afterEach(() => {
		tracker.reset();
	});

	it('purges what its create hook declared before the insert failed', async () => {
		const declarePurge = (
			entries: unknown,
			_meta: unknown,
			context: any,
		) => {
			context.scopedCache.purgeBy({ collection: 'children' });

			return entries;
		};

		tracker.on.insert('test').simulateError('duplicate key');
		emitter.onFilter('items.create', declarePurge);

		try {
			await expect(new ItemsService('test', { knex: db, schema })
				.upsertMany([{ name: 'new' }])).rejects.toThrow(new Error(
				`insert into "test" ("name") values ('new') - duplicate key`,
			));

			expect(purgeScopedCache).toHaveBeenCalledExactlyOnceWith(
				{ clear: expect.any(Function), delete: expect.any(Function) },
				'test',
				[],
				expect.anything(),
				{
					declaredFingerprints: [{ collection: 'children' }],
					changedCollections: [],
					includeBareFingerprint: false,
				},
			);
		}
		finally {
			emitter.offFilter('items.create', declarePurge);
		}
	});
});

describe(oneLine`
	Services / Items / a write a written hook makes on its transaction
`, () => {
	let db: Knex;
	let tracker: Tracker;

	beforeAll(() => {
		db = knex.default({ client: MockClient });
		tracker = createTracker(db);
	});

	beforeEach(() => {
		vi.mocked(purgeScopedCache).mockClear();
		tracker.on.select('test').response([{ id: 1, name: 'Before' }]);
		tracker.on.insert('test').response([{ id: 1 }]);
		tracker.on.update('test').response(1);
		tracker.on.insert('children').response([{ id: 9 }]);
	});

	afterEach(() => {
		tracker.reset();
	});

	it(oneLine`
		purges the child a created hook writes on its transaction once the create
		commits
	`, async () => {
		// On `test` alone: the child's own create emits `items.created` too.
		const writeChild = async (_rows: unknown, _meta: unknown, context: any) => {
			await new ItemsService('children', { knex: context.transaction, schema })
				.createOne({ parent_id: 1 });

			expect(purgeScopedCache).not.toHaveBeenCalled();
		};

		emitter.onFilter('test.items.created', writeChild);

		try {
			await new ItemsService('test', { knex: db, schema })
				.createOne({ name: 'Test' });

			expect(purgeScopedCache).toHaveBeenNthCalledWith(
				1,
				expect.anything(),
				'children',
				expect.anything(),
				expect.anything(),
				expect.anything(),
			);
		}
		finally {
			emitter.offFilter('test.items.created', writeChild);
		}
	});

	it(oneLine`
		purges the child an updated hook writes on its transaction once the update
		commits
	`, async () => {
		const writeChild = async (_groups: unknown, _meta: unknown, context: any) => {
			await new ItemsService('children', { knex: context.transaction, schema })
				.createOne({ parent_id: 1 });

			expect(purgeScopedCache).not.toHaveBeenCalled();
		};

		emitter.onFilter('test.items.updated', writeChild);

		try {
			await new ItemsService('test', { knex: db, schema })
				.updateOne(1, { name: 'Test' });

			expect(purgeScopedCache).toHaveBeenNthCalledWith(
				1,
				expect.anything(),
				'children',
				expect.anything(),
				expect.anything(),
				expect.anything(),
			);
		}
		finally {
			emitter.offFilter('test.items.updated', writeChild);
		}
	});

	it(oneLine`
		purges the child a created hook writes in a savepoint of its transaction
		once the create commits
	`, async () => {
		const writeChild = async (_rows: unknown, _meta: unknown, context: any) => {
			await context.transaction.transaction(async (savepointTrx: Knex) => {
				await new ItemsService('children', { knex: savepointTrx, schema })
					.createOne({ parent_id: 1 });
			});

			expect(purgeScopedCache).not.toHaveBeenCalled();
		};

		emitter.onFilter('test.items.created', writeChild);

		try {
			await new ItemsService('test', { knex: db, schema })
				.createOne({ name: 'Test' });

			expect(purgeScopedCache).toHaveBeenNthCalledWith(
				1,
				expect.anything(),
				'children',
				expect.anything(),
				expect.anything(),
				expect.anything(),
			);
		}
		finally {
			emitter.offFilter('test.items.created', writeChild);
		}
	});
});

describe('Services / Items / a batch delete naming a key no row holds', () => {
	let database: Knex;

	beforeEach(async () => {
		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('test', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database.schema.createTable('children', (table) => {
			table.increments('id');
			table.integer('parent_id');
		});

		await database('test').insert([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);
	});

	afterEach(async () => {
		await database.destroy();
	});

	it('refuses an admin with a not found, deleting none', async () => {
		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		await expect(adminService.deleteMany([1, 999, 2])).rejects.toStrictEqual(
			new ItemNotFoundError({ collection: 'test', primaryKey: 999 }),
		);

		await expect(database('test').select('id')
			.orderBy('id')).resolves.toStrictEqual([{ id: 1 }, { id: 2 }]);
	});

	it('deletes for an admin every key a row holds, one spelled twice', async () => {
		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		await expect(adminService.deleteMany([1, '1'])).resolves.toStrictEqual([
			1,
			'1',
		]);

		await expect(database('test').select('id'))
			.resolves.toStrictEqual([{ id: 2 }]);
	});

	it('refuses an admin delete a trigger keeps a row of', async () => {
		await database.raw(`
			CREATE TRIGGER keep_two BEFORE DELETE ON test WHEN old.id = 2
			BEGIN SELECT RAISE(IGNORE); END
		`);

		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		await expect(adminService.deleteMany([1, 2])).rejects.toStrictEqual(
			new InvalidPayloadError({
				reason: '"test" deleted 1 of the 2 rows named:'
					+ ' a rule or trigger on the table kept the others',
			}),
		);

		await expect(database('test').select('id')
			.orderBy('id')).resolves.toStrictEqual([{ id: 1 }, { id: 2 }]);
	});

	it(oneLine`
		skips for an admin a key its query found and another delete took
	`, async () => {
		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		vi.spyOn(adminService, 'getKeysByQuery').mockResolvedValue([1, 999]);

		await expect(adminService.deleteByQuery({})).resolves.toStrictEqual([
			1,
			999,
		]);

		await expect(database('test').select('id'))
			.resolves.toStrictEqual([{ id: 2 }]);
	});

	it('keeps a non-admin delete of a key no row holds going', async () => {
		const userService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: false, user: 'user-1' } as any,
		});

		await expect(userService.deleteMany([1, 999])).resolves.toStrictEqual([
			1,
			999,
		]);

		await expect(database('test').select('id'))
			.resolves.toStrictEqual([{ id: 2 }]);
	});
});

describe('Services / Items / a single-item write naming a key no row holds', () => {
	let database: Knex;
	let selectStatements: string[];

	beforeEach(async () => {
		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('test', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database.schema.createTable('children', (table) => {
			table.increments('id');
			table.integer('parent_id');
		});

		await database('test').insert([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);

		// The revision snapshot reads the children too, and `run-ast` pages a
		// to-many until a batch comes back short: unset, it never does.
		env['RELATIONAL_BATCH_SIZE'] = 250;

		selectStatements = [];

		database.on('query', (query: { sql: string }) => {
			if (query.sql.startsWith('select')) {
				selectStatements.push(query.sql);
			}
		});
	});

	afterEach(async () => {
		delete env['RELATIONAL_BATCH_SIZE'];
		await database.destroy();
	});

	it('updates for an admin a row that exists, reading its revision', async () => {
		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		await expect(adminService.updateOne(1, { name: 'patched' }))
			.resolves.toBe(1);

		expect(selectStatements).toStrictEqual([
			'select `test`.`id`, `test`.`name` from `test`'
				+ ' where (`test`.`id` in (?)) order by `test`.`id` asc limit ?',
			'select `children`.`parent_id`, `children`.`id` from `children`'
				+ ' where `children`.`parent_id` in (?)'
				+ ' order by `children`.`id` asc limit ?',
		]);

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'patched' },
			{ id: 2, name: 'two' },
		]);
	});

	it('deletes for an admin a row that exists with no read', async () => {
		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		await expect(adminService.deleteOne(1)).resolves.toBe(1);

		expect(selectStatements).toStrictEqual([]);

		await expect(database('test').select('id'))
			.resolves.toStrictEqual([{ id: 2 }]);
	});

	it('refuses an admin update of a key no row holds, after its hooks', async () => {
		const updateFilter = vi.fn((payload: unknown) => payload);

		emitter.onFilter('test.items.update', updateFilter);

		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		try {
			await expect(adminService.updateOne(999, { name: 'patched' }))
				.rejects.toStrictEqual(
					new ItemNotFoundError({ collection: 'test', primaryKey: 999 }),
				);
		}
		finally {
			emitter.offFilter('test.items.update', updateFilter);
		}

		expect(updateFilter).toHaveBeenCalledTimes(1);

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);
	});

	it('refuses an admin update of a key no row holds a hook cancelled', async () => {
		const cancellingFilter = vi.fn(() => null);

		emitter.onFilter('test.items.update', cancellingFilter);

		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		try {
			await expect(adminService.updateOne(
				999,
				{ name: 'patched' },
				{ allowFilterCancel: true },
			)).rejects.toStrictEqual(
				new ItemNotFoundError({ collection: 'test', primaryKey: 999 }),
			);
		}
		finally {
			emitter.offFilter('test.items.update', cancellingFilter);
		}

		expect(cancellingFilter).toHaveBeenCalledTimes(1);
	});

	it('refuses a single-item update a hook adds a row to', async () => {
		const addingFilter = vi.fn((entries: UpdateGroup[]) => {
			return [{ data: entries[0]!.data, keys: [...entries[0]!.keys, 2] }];
		});

		emitter.onFilter('test.items.update', addingFilter);

		const service = new ItemsService('test', { knex: database, schema });

		try {
			await expect(service.updateOne(1, { name: 'patched' }))
				.rejects.toStrictEqual(new InvalidPayloadError({
					reason: 'A "items.update" filter hook answered updateOne '
						+ 'with row 2, which it was not sent',
				}));
		}
		finally {
			emitter.offFilter('test.items.update', addingFilter);
		}

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);
	});

	it('refuses a single-item update a hook takes another row over in', async () => {
		const takingOverFilter = vi.fn((entries: UpdateGroup[]) => {
			return [{ key: 2 }, entries[0]!];
		});

		emitter.onFilter('test.items.update', takingOverFilter);

		const service = new ItemsService('test', { knex: database, schema });

		try {
			await expect(service.updateOne(1, { name: 'patched' }))
				.rejects.toStrictEqual(new InvalidPayloadError({
					reason: 'A "items.update" filter hook answered updateOne '
						+ 'with row 2, which it was not sent',
				}));
		}
		finally {
			emitter.offFilter('test.items.update', takingOverFilter);
		}

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);
	});

	it('refuses the key a single-item update hook adds before the row', async () => {
		const addingFilter = vi.fn((entries: UpdateGroup[]) => {
			return [{
				data: entries[0]!.data,
				keys: [...entries[0]!.keys, 'not-a-number'],
			}];
		});

		emitter.onFilter('test.items.update', addingFilter);

		const service = new ItemsService('test', { knex: database, schema });

		try {
			await expect(service.updateOne(1, { name: 'patched' }))
				.rejects.toStrictEqual(new InvalidPayloadError({
					reason: 'Primary key of test must be an integer '
						+ 'instead of "not-a-number"',
				}));
		}
		finally {
			emitter.offFilter('test.items.update', addingFilter);
		}
	});

	it('refuses a single-item upsert a hook adds a row to', async () => {
		const addingFilter = vi.fn((entries: UpdateGroup[]) => {
			return [{ data: entries[0]!.data, keys: [...entries[0]!.keys, 2] }];
		});

		emitter.onFilter('test.items.update', addingFilter);

		const service = new ItemsService('test', { knex: database, schema });

		try {
			await expect(service.upsertOne({ id: 1, name: 'patched' }))
				.rejects.toStrictEqual(new InvalidPayloadError({
					reason: 'A "items.update" filter hook answered updateOne '
						+ 'with row 2, which it was not sent',
				}));
		}
		finally {
			emitter.offFilter('test.items.update', addingFilter);
		}

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);
	});

	it('updates, when asked, a row a hook adds to an upsertOne', async () => {
		const addingFilter = vi.fn((entries: UpdateGroup[]) => {
			return [{ data: entries[0]!.data, keys: [...entries[0]!.keys, 2] }];
		});

		emitter.onFilter('test.items.update', addingFilter);

		const service = new ItemsService('test', { knex: database, schema });

		try {
			await expect(service.upsertOne(
				{ id: 1, name: 'patched' },
				{ refuseHookAddedRows: false },
			)).resolves.toBe(1);
		}
		finally {
			emitter.offFilter('test.items.update', addingFilter);
		}

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'patched' },
			{ id: 2, name: 'patched' },
		]);
	});

	it('refuses an admin delete of a key no row holds', async () => {
		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		await expect(adminService.deleteOne(999)).rejects.toStrictEqual(
			new ItemNotFoundError({ collection: 'test', primaryKey: 999 }),
		);

		await expect(database('test').select('id')
			.orderBy('id')).resolves.toStrictEqual([{ id: 1 }, { id: 2 }]);
	});

	it('refuses an admin update writing nothing to a key no row holds', async () => {
		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		await expect(adminService.updateOne(999, {})).rejects.toStrictEqual(
			new ItemNotFoundError({ collection: 'test', primaryKey: 999 }),
		);

		await expect(adminService.updateOne(1, {})).resolves.toBe(1);
	});

	it('updates for an admin a row a trigger keeps unchanged', async () => {
		await database.raw(`
			CREATE TRIGGER keep_two BEFORE UPDATE ON test WHEN old.id = 2
			BEGIN SELECT RAISE(IGNORE); END
		`);

		const adminService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: true } as any,
		});

		await expect(adminService.updateOne(2, { name: 'patched' }))
			.resolves.toBe(2);

		// the short count reads the held row, then the revision reads it again
		expect(selectStatements).toStrictEqual([
			'select `id` from `test` where `id` in (?)',
			'select `test`.`id`, `test`.`name` from `test`'
				+ ' where (`test`.`id` in (?)) order by `test`.`id` asc limit ?',
			'select `children`.`parent_id`, `children`.`id` from `children`'
				+ ' where `children`.`parent_id` in (?)'
				+ ' order by `children`.`id` asc limit ?',
		]);

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);
	});

	it('keeps a non-admin update of a key no row holds going', async () => {
		const userService = new ItemsService('test', {
			knex: database,
			schema,
			accountability: { admin: false, user: 'user-1' } as any,
		});

		await expect(userService.updateOne(999, { name: 'patched' }))
			.resolves.toBe(999);
	});
});

describe('Services / Items / a batched upsert', () => {
	let database: Knex;
	let sqlStatements: string[];

	// the relational paths below load PayloadService's lazy `get-service.js` graph
	beforeAll(async () => {
		await import('../utils/get-service.js');
	}, 120_000);

	beforeEach(async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('test', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database('test').insert([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);

		sqlStatements = [];

		database.on('query', (query: { sql: string }) => {
			sqlStatements.push(query.sql);
		});
	});

	afterEach(async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');
		await database.destroy();
	});

	it('reads once, updates the found keys, then creates the others', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 3, name: 'three' },
			{ id: 1, name: 'uno' },
			{ id: 4, name: 'four' },
			{ id: 2, name: 'dos' },
		], { mutationBatching: 'minimizeMutations' }))
			.resolves.toStrictEqual([3, 1, 4, 2]);

		// sqlite writes one statement per update group (#610), postgres one batch
		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `test` where `id` in (?, ?, ?, ?)',
			'update `test` set `name` = ? where `id` in (?)',
			'update `test` set `name` = ? where `id` in (?)',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`id`, `name`) select ? as `id`, ? as `name`'
				+ ' union all select ? as `id`, ? as `name` returning `id`',
			'COMMIT;',
		]);

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'dos' },
			{ id: 3, name: 'three' },
			{ id: 4, name: 'four' },
		]);
	});

	it('starts a new run at a repeated key, the last payload winning', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 3, name: 'first' },
			{ id: 1, name: 'uno' },
			{ id: '3', name: 'last' },
		])).resolves.toStrictEqual([3, 1, '3']);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `test` where `id` in (?, ?)',
			'insert into `test` (`id`, `name`) values (?, ?) returning `id`',
			'update `test` set `name` = ? where `id` in (?)',
			'select `id` from `test` where `id` in (?)',
			'update `test` set `name` = ? where `id` in (?)',
			'COMMIT;',
		]);

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'two' },
			{ id: 3, name: 'last' },
		]);
	});

	it('answers null at the payload a create filter cancels', async () => {
		const cancelRefused = (entries: (CreateEntry | null)[]) => {
			return mapCreateRows(entries, (data) => {
				return data['name'] === 'refused'
					? null
					: data;
			});
		};

		emitter.onFilter('test.items.create', cancelRefused);

		try {
			await expect(new ItemsService('test', { knex: database, schema })
				.upsertMany(
					[
						{ id: 3, name: 'refused' },
						{ id: 1, name: 'uno' },
						{ id: 4, name: 'four' },
					],
					{ allowFilterCancel: true },
				)).resolves.toStrictEqual([null, 1, 4]);
		}
		finally {
			emitter.offFilter('test.items.create', cancelRefused);
		}

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'two' },
			{ id: 4, name: 'four' },
		]);
	});

	it('answers null at the payload an update filter cancels', async () => {
		const cancelRowOne = (groups: UpdateGroup[]) => {
			return mapUpdateRows(groups, (data, key) => {
				return key === 1
					? null
					: data;
			});
		};

		emitter.onFilter('test.items.update', cancelRowOne);

		try {
			await expect(new ItemsService('test', { knex: database, schema })
				.upsertMany(
					[
						{ id: 1, name: 'refused' },
						{ id: 2, name: 'dos' },
						{ id: 4, name: 'four' },
					],
					{ allowFilterCancel: true },
				)).resolves.toStrictEqual([null, 2, 4]);
		}
		finally {
			emitter.offFilter('test.items.update', cancelRowOne);
		}

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'dos' },
			{ id: 4, name: 'four' },
		]);
	});

	it('refuses a key of the wrong type before reading or writing', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 1, name: 'uno' },
			{ id: 'abc', name: 'wrong' },
		])).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'Primary key of test must be an integer instead of "abc"',
		}));

		expect(sqlStatements).toStrictEqual([]);
	});

	it('refuses a key of the wrong type before reading its scope', async () => {
		const scopedSchema = new SchemaBuilder()
			.collection('test', (c) => {
				c.field('id').id();
				c.field('name').string();
			})
			.build();

		scopedSchema.collections['test']!.scopedCacheFields = ['name'];

		await expect(new ItemsService('test', { knex: database, schema: scopedSchema })
			.upsertOne({ id: 'abc', name: 'wrong' }))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'Primary key of test must be an integer instead of "abc"',
			}));

		expect(sqlStatements).toStrictEqual([]);
	});

	it('takes back the updates of a run whose create half fails', async () => {
		const refuseBoom = (entries: (CreateEntry | null)[]) => {
			return mapCreateRows(entries, (data) => {
				if (data['name'] === 'boom') {
					throw new Error('boom refused');
				}

				return data;
			});
		};

		emitter.onFilter('test.items.create', refuseBoom);

		try {
			await expect(new ItemsService('test', { knex: database, schema })
				.upsertMany([
					{ id: 1, name: 'uno' },
					{ name: 'boom' },
				])).rejects.toStrictEqual(new Error('boom refused'));
		}
		finally {
			emitter.offFilter('test.items.create', refuseBoom);
		}

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);
	});

	it('writes the row a hook adds after the same row sent in the batch', async () => {
		const shiftingFilter = (groups: UpdateGroup[]) => {
			return [...groups, { data: { name: 'shifted' }, keys: [2] }];
		};

		emitter.onFilter('test.items.update', shiftingFilter);

		try {
			await expect(new ItemsService('test', { knex: database, schema })
				.upsertMany([
					{ id: 1, name: 'uno' },
					{ id: 2, name: 'dos' },
				])).resolves.toStrictEqual([1, 2]);
		}
		finally {
			emitter.offFilter('test.items.update', shiftingFilter);
		}

		await expect(database('test').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'shifted' },
		]);
	});

	it(oneLine`
		creates a row before the payload after it points its parent at it
	`, async () => {
		const nodesSchema = new SchemaBuilder()
			.collection('nodes', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('parent').m2o('nodes');
			})
			.build();

		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('nodes', (table) => {
			table.increments('id');
			table.string('name');

			table.integer('parent').references('id')
				.inTable('nodes');
		});

		await database('nodes').insert({ id: 1, name: 'one' });

		await expect(new ItemsService('nodes', { knex: database, schema: nodesSchema })
			.upsertMany([
				{ id: 5, name: 'five' },
				{ id: 1, parent: 5 },
			])).resolves.toStrictEqual([5, 1]);

		await expect(database('nodes').select('id', 'name', 'parent')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one', parent: 5 },
			{ id: 5, name: 'five', parent: null },
		]);
	});

	it('updates a row a payload before it created as its nested child', async () => {
		const nodesSchema = new SchemaBuilder()
			.collection('nodes', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('children').o2m('nodes', 'parent');
				c.field('parent').m2o('nodes');
			})
			.build();

		await database.schema.createTable('nodes', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('parent');
		});

		await database('nodes').insert({ id: 1, name: 'one' });

		await expect(new ItemsService('nodes', { knex: database, schema: nodesSchema })
			.upsertMany([
				{ id: 1, children: [{ id: 2, name: 'a' }] },
				{ id: 2, name: 'y' },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('nodes').select('id', 'name', 'parent')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one', parent: null },
			{ id: 2, name: 'y', parent: 1 },
		]);
	});

	it(oneLine`
		recreates a row a payload before it deleted by clearing its children
	`, async () => {
		const nodesSchema = new SchemaBuilder()
			.collection('nodes', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('children').o2m('nodes', 'parent');
				c.field('parent').m2o('nodes');
			})
			.build();

		nodesSchema.relations[0]!.meta!.one_deselect_action = 'delete';

		await database.schema.createTable('nodes', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('parent');
		});

		await database('nodes').insert([
			{ id: 2, name: 'two' },
			{ id: 7, name: 'seven', parent: 2 },
		]);

		await expect(new ItemsService('nodes', { knex: database, schema: nodesSchema })
			.upsertMany([
				{ id: 2, children: null },
				{ id: 7, name: 'x' },
			])).resolves.toStrictEqual([2, 7]);

		await expect(database('nodes').select('id', 'name', 'parent')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 2, name: 'two', parent: null },
			{ id: 7, name: 'x', parent: null },
		]);
	});

	it(oneLine`
		creates a row before the payload after it nests a row pointing back at it
	`, async () => {
		const cycleSchema = new SchemaBuilder()
			.collection('a', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('b').m2o('b');
			})
			.collection('b', (c) => {
				c.field('id').id();
				c.field('a').m2o('a');
			})
			.build();

		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('a', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('b');
		});

		await database.schema.createTable('b', (table) => {
			table.increments('id');

			table.integer('a').references('id')
				.inTable('a');
		});

		await database('a').insert({ id: 10, name: 'ten' });

		await expect(new ItemsService('a', { knex: database, schema: cycleSchema })
			.upsertMany([
				{ id: 50, name: 'new' },
				{ id: 10, b: { id: 90, a: 50 } },
			])).resolves.toStrictEqual([50, 10]);

		await expect(database('a').select('id', 'name', 'b')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 10, name: 'ten', b: 90 },
			{ id: 50, name: 'new', b: null },
		]);

		await expect(database('b').select('id', 'a')).resolves.toStrictEqual([
			{ id: 90, a: 50 },
		]);
	});

	it(oneLine`
		creates a row before the payload after it nests children pointing at it
	`, async () => {
		const cycleSchema = new SchemaBuilder()
			.collection('a', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('bs').o2m('b', 'parent');
			})
			.collection('b', (c) => {
				c.field('id').id();
				c.field('parent').m2o('a');
				c.field('other_a').m2o('a');
			})
			.build();

		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('a', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database.schema.createTable('b', (table) => {
			table.increments('id');
			table.integer('parent');

			table.integer('other_a').references('id')
				.inTable('a');
		});

		await database('a').insert({ id: 10, name: 'ten' });

		await expect(new ItemsService('a', { knex: database, schema: cycleSchema })
			.upsertMany([
				{ id: 50, name: 'new' },
				{ id: 10, bs: [{ id: 90, other_a: 50 }] },
			])).resolves.toStrictEqual([50, 10]);

		await expect(database('b').select('id', 'parent', 'other_a'))
			.resolves.toStrictEqual([{ id: 90, parent: 10, other_a: 50 }]);
	});

	it('gives the child two payloads naming it by key to the last one', async () => {
		const notesSchema = new SchemaBuilder()
			.collection('entries', (c) => {
				c.field('id').id();
				c.field('notes').o2m('notes', 'entry');
			})
			.collection('notes', (c) => {
				c.field('id').id();
				c.field('entry').m2o('entries');
			})
			.build();

		await database.schema.createTable('entries', (table) => {
			table.increments('id');
		});

		await database.schema.createTable('notes', (table) => {
			table.increments('id');
			table.integer('entry');
		});

		await database('entries').insert({ id: 2 });
		await database('notes').insert({ id: 9, entry: null });

		await expect(new ItemsService('entries', { knex: database, schema: notesSchema })
			.upsertMany([
				{ id: 3, notes: [9] },
				{ id: 2, notes: [9] },
			])).resolves.toStrictEqual([3, 2]);

		await expect(database('notes').select('id', 'entry'))
			.resolves.toStrictEqual([{ id: 9, entry: 2 }]);
	});

	it('upserts a payload nesting a row in its own run', async () => {
		const taggedSchema = new SchemaBuilder()
			.collection('test', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('tag').m2o('tags');
			})
			.collection('tags', (c) => {
				c.field('id').id();
				c.field('name').string();
			})
			.build();

		await database.schema.alterTable('test', (table) => {
			table.integer('tag');
		});

		await database.schema.createTable('tags', (table) => {
			table.increments('id');
			table.string('name');
		});

		sqlStatements = [];

		await expect(new ItemsService('test', { knex: database, schema: taggedSchema })
			.upsertMany([
				{ id: 3, name: 'three' },
				{ id: 1, tag: { id: 7, name: 'seven' } },
				{ id: 4, tag: 7 },
				{ id: 2, name: 'dos' },
			])).resolves.toStrictEqual([3, 1, 4, 2]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `test` where `id` in (?)',
			'insert into `test` (`id`, `name`) values (?, ?) returning `id`',
			'select `id` from `test` where `id` in (?)',
			'select `id` from `tags` where `id` in (?)',
			'insert into `tags` (`id`, `name`) values (?, ?) returning `id`',
			'update `test` set `tag` = ? where `id` in (?)',
			'select `id` from `test` where `id` in (?, ?)',
			'insert into `test` (`id`, `tag`) values (?, ?) returning `id`',
			'update `test` set `name` = ? where `id` in (?)',
			'COMMIT;',
		]);

		await expect(database('test').select('id', 'name', 'tag')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one', tag: 7 },
			{ id: 2, name: 'dos', tag: null },
			{ id: 3, name: 'three', tag: null },
			{ id: 4, name: null, tag: 7 },
		]);
	});

	it('upserts the payloads nesting a new keyless record in one run', async () => {
		const taggedSchema = new SchemaBuilder()
			.collection('test', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('tag').m2o('tags');
			})
			.collection('tags', (c) => {
				c.field('id').id();
				c.field('name').string();
			})
			.build();

		await database.schema.alterTable('test', (table) => {
			table.integer('tag');
		});

		await database.schema.createTable('tags', (table) => {
			table.increments('id');
			table.string('name');
		});

		sqlStatements = [];

		await expect(new ItemsService('test', { knex: database, schema: taggedSchema })
			.upsertMany([
				{ name: 'a', tag: { name: 'x' } },
				{ name: 'b', tag: { name: 'y' } },
				{ name: 'c', tag: { name: 'x' } },
			])).resolves.toStrictEqual([3, 4, 5]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select sqlite_version() as version limit ?',
			'insert into `tags` (`name`) select ? as `name`'
				+ ' union all select ? as `name` union all select ? as `name`'
				+ ' returning `id`',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`name`, `tag`) select ? as `name`, ? as `tag`'
				+ ' union all select ? as `name`, ? as `tag`'
				+ ' union all select ? as `name`, ? as `tag` returning `id`',
			'COMMIT;',
		]);

		await expect(database('test').select('id', 'name', 'tag')
			.where('id', '>', 2)
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 3, name: 'a', tag: 1 },
			{ id: 4, name: 'b', tag: 2 },
			{ id: 5, name: 'c', tag: 3 },
		]);
	});

	it(oneLine`
		upserts the payloads nesting a record by its key alone in one run
	`, async () => {
		await database.schema.alterTable('test', (table) => {
			table.integer('tag');
		});

		await database.schema.createTable('tags', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database('tags').insert([
			{ id: 7, name: 'seven' },
			{ id: 8, name: 'eight' },
		]);

		sqlStatements = [];

		await expect(new ItemsService('test', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('test', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('tag').m2o('tags');
				})
				.collection('tags', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build(),
		})
			.upsertMany([
				{ name: 'a', tag: { id: 7 } },
				{ name: 'b', tag: { id: 8 } },
				{ name: 'c', tag: { id: 9 } },
			])).resolves.toStrictEqual([3, 4, 5]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `tags` where `id` in (?, ?, ?)',
			'select `id` from `tags` where `id` in (?)',
			'insert into `tags` (`id`) values (?) returning `id`',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`name`, `tag`) select ? as `name`, ? as `tag`'
				+ ' union all select ? as `name`, ? as `tag`'
				+ ' union all select ? as `name`, ? as `tag` returning `id`',
			'COMMIT;',
		]);

		await expect(database('test').select('id', 'name', 'tag')
			.where('id', '>', 2)
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 3, name: 'a', tag: 7 },
			{ id: 4, name: 'b', tag: 8 },
			{ id: 5, name: 'c', tag: 9 },
		]);

		await expect(database('tags').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 7, name: 'seven' },
			{ id: 8, name: 'eight' },
			{ id: 9, name: null },
		]);
	});

	it(oneLine`
		upserts two payloads naming one missing record by key in one run
	`, async () => {
		await database.schema.alterTable('test', (table) => {
			table.integer('tag');
		});

		await database.schema.createTable('tags', (table) => {
			table.increments('id');
			table.string('name');
		});

		sqlStatements = [];

		await expect(new ItemsService('test', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('test', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('tag').m2o('tags');
				})
				.collection('tags', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build(),
		})
			.upsertMany([
				{ name: 'a', tag: { id: 9 } },
				{ name: 'b', tag: { id: 9 } },
			])).resolves.toStrictEqual([3, 4]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `tags` where `id` in (?, ?)',
			'select `id` from `tags` where `id` in (?)',
			'insert into `tags` (`id`) values (?) returning `id`',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`name`, `tag`) select ? as `name`, ? as `tag` '
				+ 'union all select ? as `name`, ? as `tag` returning `id`',
			'COMMIT;',
		]);

		await expect(database('test')
			.select('id', 'tag')
			.where('id', '>', 2))
			.resolves.toStrictEqual([
				{ id: 3, tag: 9 },
				{ id: 4, tag: 9 },
			]);

		await expect(database('tags').select('id', 'name'))
			.resolves.toStrictEqual([{ id: 9, name: null }]);
	});

	it(oneLine`
		upserts a payload naming a missing record by key after one creating
		a keyless record
	`, async () => {
		await database.schema.alterTable('test', (table) => {
			table.integer('tag');
		});

		await database.schema.createTable('tags', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database('tags').insert([
			{ id: 7, name: 'seven' },
			{ id: 8, name: 'eight' },
		]);

		await expect(new ItemsService('test', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('test', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('tag').m2o('tags');
				})
				.collection('tags', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build(),
		})
			.upsertMany([
				{ name: 'a', tag: { name: 'new' } },
				{ name: 'b', tag: { id: 9 } },
			], { mutationBatching: 'minimizeMutations' }))
			.resolves.toStrictEqual([3, 4]);

		await expect(database('test').select('id', 'name', 'tag')
			.where('id', '>', 2)
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 3, name: 'a', tag: 9 },
			{ id: 4, name: 'b', tag: 9 },
		]);
	});

	it(oneLine`
		upserts a payload naming a missing record by key before one updating
		a row with a keyless record
	`, async () => {
		await database.schema.alterTable('test', (table) => {
			table.integer('tag');
		});

		await database.schema.createTable('tags', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database('tags').insert([
			{ id: 7, name: 'seven' },
			{ id: 8, name: 'eight' },
		]);

		await expect(new ItemsService('test', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('test', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('tag').m2o('tags');
				})
				.collection('tags', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build(),
		})
			.upsertMany([
				{ name: 'b', tag: { id: 9 } },
				{ id: 1, tag: { name: 'z' } },
			], { mutationBatching: 'minimizeMutations' }))
			.resolves.toStrictEqual([3, 1]);

		await expect(database('test').select('id', 'name', 'tag')
			.whereIn('id', [1, 3])
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one', tag: 10 },
			{ id: 3, name: 'b', tag: 9 },
		]);

		await expect(database('tags').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 7, name: 'seven' },
			{ id: 8, name: 'eight' },
			{ id: 9, name: null },
			{ id: 10, name: 'z' },
		]);
	});

	it(oneLine`
		upserts a payload naming a missing record by key after one holding a
		keyless and a key-only record of that collection
	`, async () => {
		await database.schema.alterTable('test', (table) => {
			table.integer('tag');
			table.integer('alt_tag');
		});

		await database.schema.createTable('tags', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database('tags').insert([
			{ id: 7, name: 'seven' },
			{ id: 8, name: 'eight' },
		]);

		await expect(new ItemsService('test', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('test', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('tag').m2o('tags');
					c.field('alt_tag').m2o('tags');
				})
				.collection('tags', (c) => {
					c.field('id').id();
					c.field('name').string();
				})
				.build(),
		})
			.upsertMany([
				{ name: 'a', tag: { name: 'new' }, alt_tag: { id: 7 } },
				{ name: 'b', tag: { id: 9 } },
			], { mutationBatching: 'minimizeMutations' }))
			.resolves.toStrictEqual([3, 4]);

		await expect(database('test').select('id', 'name', 'tag', 'alt_tag')
			.where('id', '>', 2)
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 3, name: 'a', tag: 9, alt_tag: 7 },
			{ id: 4, name: 'b', tag: 9, alt_tag: null },
		]);
	});

	it(oneLine`
		upserts a payload nesting a record of its any-to-one field alone
	`, async () => {
		const itemSchema = new SchemaBuilder()
			.collection('test', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('item').a2o(['post']);
			})
			.collection('post', (c) => {
				c.field('id').id();
				c.field('title').string();
			})
			.build();

		await database.schema.alterTable('test', (table) => {
			table.string('item');
			table.string('collection');
		});

		await database.schema.createTable('post', (table) => {
			table.increments('id');
			table.string('title');
		});

		await expect(new ItemsService('test', { knex: database, schema: itemSchema })
			.upsertMany([
				{ name: 'a', item: { title: 'x' }, collection: 'post' },
				{ name: 'b', item: { title: 'y' }, collection: 'post' },
			])).resolves.toStrictEqual([3, 4]);

		await expect(database('test').select('id', 'name', 'item', 'collection')
			.where('id', '>', 2)
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 3, name: 'a', item: '1', collection: 'post' },
			{ id: 4, name: 'b', item: '2', collection: 'post' },
		]);
	});

	it(oneLine`
		creates a row before the payload after it nests a keyless row naming it
		through an any-to-one field
	`, async () => {
		const pointerSchema = new SchemaBuilder()
			.collection('a', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('b').m2o('b');
			})
			.collection('b', (c) => {
				c.field('id').id();
				c.field('item').a2o(['a']);
			})
			.build();

		await database.schema.createTable('a', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('b');
		});

		await database.schema.createTable('b', (table) => {
			table.increments('id');
			table.string('item');
			table.string('collection');
		});

		sqlStatements = [];

		await expect(new ItemsService('a', { knex: database, schema: pointerSchema })
			.upsertMany([
				{ name: 'new', b: null },
				{ name: 'next', b: { item: '1', collection: 'a' } },
			])).resolves.toStrictEqual([1, 2]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'insert into `a` (`b`, `name`) values (?, ?) returning `id`',
			'insert into `b` (`collection`, `item`) values (?, ?) returning `id`',
			'insert into `a` (`b`, `name`) values (?, ?) returning `id`',
			'COMMIT;',
		]);
	});

	it(oneLine`
		creates a row before the payload after it nests a keyless row pointing
		back at it
	`, async () => {
		const cycleSchema = new SchemaBuilder()
			.collection('a', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('b').m2o('b');
			})
			.collection('b', (c) => {
				c.field('id').id();
				c.field('a').m2o('a');
			})
			.build();

		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('a', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('b');
		});

		await database.schema.createTable('b', (table) => {
			table.increments('id');

			table.integer('a').references('id')
				.inTable('a');
		});

		await expect(new ItemsService('a', { knex: database, schema: cycleSchema })
			.upsertMany([
				{ name: 'new', b: null },
				{ name: 'next', b: { a: 1 } },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('b').select('id', 'a')).resolves.toStrictEqual([
			{ id: 1, a: 1 },
		]);
	});

	it(oneLine`
		creates a row before the payload after it nests a keyless row nesting
		another
	`, async () => {
		const chainSchema = new SchemaBuilder()
			.collection('a', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('b').m2o('b');
			})
			.collection('b', (c) => {
				c.field('id').id();
				c.field('c').m2o('c');
			})
			.collection('c', (c) => {
				c.field('id').id();
				c.field('a').m2o('a');
			})
			.build();

		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('a', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('b');
		});

		await database.schema.createTable('b', (table) => {
			table.increments('id');
			table.integer('c');
		});

		await database.schema.createTable('c', (table) => {
			table.increments('id');

			table.integer('a').references('id')
				.inTable('a');
		});

		await expect(new ItemsService('a', { knex: database, schema: chainSchema })
			.upsertMany([
				{ name: 'new', b: null },
				{ name: 'next', b: { c: { a: 1 } } },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('c').select('id', 'a')).resolves.toStrictEqual([
			{ id: 1, a: 1 },
		]);
	});

	it(oneLine`
		creates a row before the payload after it nests a keyless row listing it
		as a child
	`, async () => {
		const listSchema = new SchemaBuilder()
			.collection('a', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('b').m2o('b');
			})
			.collection('b', (c) => {
				c.field('id').id();
				c.field('as').o2m('a', 'b');
			})
			.build();

		await database.schema.createTable('a', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('b');
		});

		await database.schema.createTable('b', (table) => {
			table.increments('id');
		});

		await expect(new ItemsService('a', { knex: database, schema: listSchema })
			.upsertMany([
				{ name: 'new', b: null },
				{ name: 'next', b: { as: [1] } },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('a').select('id', 'name', 'b')).resolves
			.toStrictEqual([
				{ id: 1, name: 'new', b: 1 },
				{ id: 2, name: 'next', b: 1 },
			]);
	});

	it('creates a row before the payload after it names it as its child', async () => {
		const nodesSchema = new SchemaBuilder()
			.collection('nodes', (c) => {
				c.field('id').id();
				c.field('name').string();
				c.field('children').o2m('nodes', 'parent');
			})
			.build();

		await database.schema.createTable('nodes', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('parent');
		});

		await database('nodes').insert({ id: 10, name: 'ten' });

		await expect(new ItemsService('nodes', { knex: database, schema: nodesSchema })
			.upsertMany([
				{ id: 20, name: 'new' },
				{ id: 10, children: [20] },
			])).resolves.toStrictEqual([20, 10]);

		await expect(database('nodes').select('id', 'name', 'parent')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 10, name: 'ten', parent: null },
			{ id: 20, name: 'new', parent: 10 },
		]);
	});

	it('creates the payloads carrying no key without reading', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([{ name: 'new' }, { name: 'newer' }]))
			.resolves.toStrictEqual([3, 4]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`name`) select ? as `name`'
				+ ' union all select ? as `name` returning `id`',
			'COMMIT;',
		]);
	});

	describe('a users upsert handing over the last admin role', () => {
		beforeEach(async () => {
			const { validateUserCountIntegrity: validateForReal }
				= await vi.importActual<
					typeof import('../utils/validate-user-count-integrity.js')
				>('../utils/validate-user-count-integrity.js');

			vi.mocked(validateUserCountIntegrity)
				.mockImplementation(validateForReal);

			await database.schema.createTable('directus_users', (table) => {
				table.uuid('id').primary();
				table.uuid('role');
				table.string('status');
			});

			await database.schema.createTable('directus_roles', (table) => {
				table.uuid('id').primary();
				table.uuid('parent');
			});

			await database.schema.createTable('directus_policies', (table) => {
				table.uuid('id').primary();
				table.boolean('admin_access');
				table.boolean('app_access');
			});

			await database.schema.createTable('directus_access', (table) => {
				table.uuid('id').primary();
				table.uuid('role');
				table.uuid('user');
				table.uuid('policy');
			});

			await database('directus_roles').insert([
				{ id: 'a0000000-0000-4000-8000-000000000001', parent: null },
				{ id: 'e0000000-0000-4000-8000-000000000001', parent: null },
			]);

			await database('directus_policies').insert({
				id: 'f0000000-0000-4000-8000-000000000001',
				admin_access: true,
				app_access: true,
			});

			await database('directus_access').insert({
				id: 'c0000000-0000-4000-8000-000000000001',
				role: 'a0000000-0000-4000-8000-000000000001',
				user: null,
				policy: 'f0000000-0000-4000-8000-000000000001',
			});

			await database('directus_users').insert({
				id: '10000000-0000-4000-8000-000000000001',
				role: 'a0000000-0000-4000-8000-000000000001',
				status: 'active',
			});
		});

		afterEach(() => {
			vi.mocked(validateUserCountIntegrity).mockReset();
		});

		it('creates the new admin before counting the admins left', async () => {
			await expect(new UsersService({
				knex: database,
				schema: new SchemaBuilder()
					.collection('directus_users', (c) => {
						c.field('id').uuid()
							.primary();

						c.field('role').uuid();
						c.field('status').string();
					})
					.build(),
			}).upsertMany([
				{
					id: '20000000-0000-4000-8000-000000000002',
					role: 'a0000000-0000-4000-8000-000000000001',
					status: 'active',
				},
				{
					id: '10000000-0000-4000-8000-000000000001',
					role: 'e0000000-0000-4000-8000-000000000001',
				},
			])).resolves.toStrictEqual([
				'20000000-0000-4000-8000-000000000002',
				'10000000-0000-4000-8000-000000000001',
			]);

			await expect(database('directus_users').select('id', 'role')
				.orderBy('id')).resolves.toStrictEqual([
				{
					id: '10000000-0000-4000-8000-000000000001',
					role: 'e0000000-0000-4000-8000-000000000001',
				},
				{
					id: '20000000-0000-4000-8000-000000000002',
					role: 'a0000000-0000-4000-8000-000000000001',
				},
			]);
		});

		it('hands the check to a caller collecting it', async () => {
			const onRequireUserIntegrityCheck = vi.fn();

			await expect(new UsersService({
				knex: database,
				schema: new SchemaBuilder()
					.collection('directus_users', (c) => {
						c.field('id').uuid()
							.primary();

						c.field('role').uuid();
						c.field('status').string();
					})
					.build(),
			}).upsertMany(
				[
					{
						id: '10000000-0000-4000-8000-000000000001',
						role: 'e0000000-0000-4000-8000-000000000001',
					},
				],
				{ onRequireUserIntegrityCheck },
			)).resolves.toStrictEqual(['10000000-0000-4000-8000-000000000001']);

			expect(onRequireUserIntegrityCheck)
				.toHaveBeenCalledExactlyOnceWith(UserIntegrityCheckFlag.All);
		});

		it('refuses a batch leaving no admin', async () => {
			await expect(new UsersService({
				knex: database,
				schema: new SchemaBuilder()
					.collection('directus_users', (c) => {
						c.field('id').uuid()
							.primary();

						c.field('role').uuid();
						c.field('status').string();
					})
					.build(),
			}).upsertMany([
				{
					id: '20000000-0000-4000-8000-000000000002',
					role: 'e0000000-0000-4000-8000-000000000001',
					status: 'active',
				},
				{
					id: '10000000-0000-4000-8000-000000000001',
					role: 'e0000000-0000-4000-8000-000000000001',
				},
			])).rejects.toMatchObject({
				message: "Can't process content. "
					+ 'Cannot remove the last admin user from the system.',
			});

			await expect(database('directus_users').select('id', 'role'))
				.resolves.toStrictEqual([
					{
						id: '10000000-0000-4000-8000-000000000001',
						role: 'a0000000-0000-4000-8000-000000000001',
					},
				]);
		});
	});
});

describe('Services / Items / the nested O2M rows of several parents', () => {
	let database: Knex;
	let sqlStatements: string[];

	const parentSchema = new SchemaBuilder()
		.collection('test', (c) => {
			c.field('id').id();
			c.field('name').string();
			c.field('children').o2m('children', 'parent_id');
		})
		.collection('children', (c) => {
			c.field('id').id();
			c.field('name').string();
			c.field('parent_id').m2o('test');
		})
		.build();

	// the relational paths below load PayloadService's lazy `get-service.js` graph
	beforeAll(async () => {
		await import('../utils/get-service.js');
	}, 120_000);

	beforeEach(async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('test', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database.schema.createTable('children', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('parent_id');
		});

		await database('test').insert([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);

		await database('children').insert([
			{ id: 5, name: 'five', parent_id: null },
			{ id: 6, name: 'six', parent_id: 1 },
			{ id: 7, name: 'seven', parent_id: 2 },
			{ id: 8, name: 'eight', parent_id: 2 },
		]);

		revisionWrites.length = 0;
		revisionParentWrites.length = 0;
		revisionParentCalls.length = 0;
		revisionIds.issued = 0;
		sqlStatements = [];

		database.on('query', (query: { sql: string }) => {
			sqlStatements.push(query.sql);
		});
	});

	afterEach(async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');
		await database.destroy();
	});

	it('gives each created parent its own children', async () => {
		await expect(new ItemsService('test', { knex: database, schema: parentSchema })
			.createMany([
				{ id: 3, children: [5, { name: 'new of three' }] },
				{ id: 4, children: [7, { id: 6, name: 'six renamed' }] },
			])).resolves.toStrictEqual([3, 4]);

		await expect(database('children').select('id', 'name', 'parent_id')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 5, name: 'five', parent_id: 3 },
			{ id: 6, name: 'six renamed', parent_id: 4 },
			{ id: 7, name: 'seven', parent_id: 4 },
			{ id: 8, name: 'eight', parent_id: 2 },
			{ id: 9, name: 'new of three', parent_id: 3 },
		]);
	});

	it(oneLine`
		leaves a child on the later parent when an earlier one updates it
		and a later one lists it
	`, async () => {
		await expect(new ItemsService('test', { knex: database, schema: parentSchema })
			.createMany([
				{ id: 3, children: { update: [{ id: 6, name: 'six of three' }] } },
				{ id: 4, children: [6] },
			])).resolves.toStrictEqual([3, 4]);

		await expect(database('children').select('id', 'name', 'parent_id')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 5, name: 'five', parent_id: null },
			{ id: 6, name: 'six of three', parent_id: 4 },
			{ id: 7, name: 'seven', parent_id: 2 },
			{ id: 8, name: 'eight', parent_id: 2 },
		]);
	});

	it(oneLine`
		reads the children the lists name once, and the children the parents
		hold once, for every created parent
	`, async () => {
		await new ItemsService('test', { knex: database, schema: parentSchema })
			.createMany([
				{ id: 3, children: [5, { name: 'new of three' }] },
				{ id: 4, children: [7, { id: 6, name: 'six renamed' }] },
			]);

		// sqlite writes one statement per update group (#610), postgres one batch
		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`id`) select ? as `id` union all select ? as `id`'
				+ ' returning `id`',
			'select `id`, `parent_id` from `children` where `id` in (?, ?, ?)',
			'select `id` from `children` where `id` in (?, ?, ?)',
			'update `children` set `parent_id` = ? where `id` in (?)',
			'insert into `children` (`name`, `parent_id`) values (?, ?) returning `id`',
			'update `children` set `parent_id` = ? where `id` in (?)',
			'update `children` set `name` = ?, `parent_id` = ? where `id` in (?)',
			'select `id`, `parent_id` from `children` where `parent_id` in (?, ?)',
			'COMMIT;',
		]);
	});

	it(oneLine`
		goes straight to the deselect of a single parent, its own read telling
		whether it holds a child left out
	`, async () => {
		await new ItemsService('test', { knex: database, schema: parentSchema })
			.updateOne(2, { children: [7] });

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id`, `parent_id` from `children` where `id` in (?)',
			'select `children`.`id` from `children` where (`children`.`parent_id` = ?'
				+ ' and `children`.`id` not in (?)) order by `children`.`id` asc',
			'update `children` set `parent_id` = ? where `id` in (?)',
			'COMMIT;',
		]);
	});

	it(oneLine`
		deselects only for the parent its probe finds holding a child left out
	`, async () => {
		await new ItemsService('test', { knex: database, schema: parentSchema })
			.updateMany([1, 2], { children: [7, 8] });

		// parent 1 leaves child 6, parent 2 gets back all it holds
		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id`, `parent_id` from `children` where `id` in (?, ?, ?, ?)',
			'select `id` from `children` where `id` in (?, ?)',
			'update `children` set `parent_id` = ? where `id` in (?, ?)',
			'select `id` from `children` where `id` in (?, ?)',
			'update `children` set `parent_id` = ? where `id` in (?, ?)',
			'select `id`, `parent_id` from `children` where `parent_id` in (?, ?)',
			'select `children`.`id` from `children` where (`children`.`parent_id` = ?'
				+ ' and `children`.`id` not in (?, ?)) order by `children`.`id` asc',
			'update `children` set `parent_id` = ? where `id` in (?)',
			'COMMIT;',
		]);

		await expect(database('children').select('id', 'parent_id')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 5, parent_id: null },
			{ id: 6, parent_id: null },
			{ id: 7, parent_id: 2 },
			{ id: 8, parent_id: 2 },
		]);
	});

	it(oneLine`
		matches parents and children named with leading zeros to the rows they
		name
	`, async () => {
		await new ItemsService('test', { knex: database, schema: parentSchema })
			.updateMany(['001', '002'], { children: ['007', '008'] });

		await expect(database('children').select('id', 'parent_id')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 5, parent_id: null },
			{ id: 6, parent_id: null },
			{ id: 7, parent_id: 2 },
			{ id: 8, parent_id: 2 },
		]);
	});

	it('leaves a child two created parents name on the last one', async () => {
		await expect(new ItemsService('test', { knex: database, schema: parentSchema })
			.createMany([
				{ id: 3, children: [7] },
				{ id: 4, children: [7] },
			])).resolves.toStrictEqual([3, 4]);

		await expect(database('children').select('id', 'parent_id')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 5, parent_id: null },
			{ id: 6, parent_id: 1 },
			{ id: 7, parent_id: 4 },
			{ id: 8, parent_id: 2 },
		]);
	});

	it(oneLine`
		leaves a child the updated keys name on the last key, back on the parent
		holding it
	`, async () => {
		await expect(new ItemsService('test', { knex: database, schema: parentSchema })
			.updateMany([1, 2], { children: [7] })).resolves.toStrictEqual([1, 2]);

		await expect(database('children').select('id', 'parent_id')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 5, parent_id: null },
			{ id: 6, parent_id: null },
			{ id: 7, parent_id: 2 },
			{ id: 8, parent_id: null },
		]);
	});

	it(oneLine`
		nullifies, per updated key, the children the payload leaves out, a
		child moved to another key included
	`, async () => {
		await expect(new ItemsService('test', { knex: database, schema: parentSchema })
			.updateBatch([
				{ id: 1, children: [7] },
				{ id: 2, children: [5] },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('children').select('id', 'parent_id')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 5, parent_id: 2 },
			{ id: 6, parent_id: null },
			{ id: 7, parent_id: 1 },
			{ id: 8, parent_id: null },
		]);
	});

	it('deletes, per updated key, the children the payload leaves out', async () => {
		const deletingSchema = structuredClone(parentSchema);

		deletingSchema.relations[0]!.meta!.one_deselect_action = 'delete';

		await expect(new ItemsService('test', { knex: database, schema: deletingSchema })
			.updateMany([1, 2], { children: [{ name: 'new' }] }))
			.resolves.toStrictEqual([1, 2]);

		await expect(database('children').select('id', 'name', 'parent_id')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 5, name: 'five', parent_id: null },
			{ id: 9, name: 'new', parent_id: 1 },
			{ id: 10, name: 'new', parent_id: 2 },
		]);
	});

	it('files each child revision under the revision of its own parent', async () => {
		await new ItemsService('test', {
			knex: database,
			schema: parentSchema,
			accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
		}).createMany([
			{ id: 3, name: 'three', children: [5, { name: 'new of three' }] },
			{ id: 4, name: 'four', children: [7] },
		]);

		expect(revisionWrites).toStrictEqual([
			[{
				activity: 1,
				collection: 'children',
				item: 5,
				data: '{"id":5,"name":"five","parent_id":3}',
				delta: '{"parent_id":3}',
			}],
			[{
				activity: 1,
				collection: 'children',
				item: 9,
				data: '{"name":"new of three","parent_id":3}',
				delta: '{"name":"new of three","parent_id":3}',
			}],
			[{
				activity: 1,
				collection: 'children',
				item: 7,
				data: '{"id":7,"name":"seven","parent_id":4}',
				delta: '{"parent_id":4}',
			}],
			[
				{
					activity: 1,
					collection: 'test',
					item: 3,
					data: '{"id":3,"name":"three","children":[5,{"name":"new of three"}]}',
					delta: '{"id":3,"name":"three","children":[5,{"name":"new of three"}]}',
				},
				{
					activity: 2,
					collection: 'test',
					item: 4,
					data: '{"id":4,"name":"four","children":[7]}',
					delta: '{"id":4,"name":"four","children":[7]}',
				},
			],
		]);

		// revisions 1 and 2 are the children of 3, revision 3 the child of 4,
		// linked by one update
		expect(revisionParentCalls).toStrictEqual([[
			{ keys: [1, 2], data: { parent: 4 } },
			{ keys: [3], data: { parent: 5 } },
		]]);
	});

	it(oneLine`
		files the revisions of a child two lists name under their parents in
		list order
	`, async () => {
		await new ItemsService('test', {
			knex: database,
			schema: parentSchema,
			accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
		}).createMany([
			{ id: 3, name: 'three', children: [{ id: 6, name: 'six of three' }] },
			{ id: 4, name: 'four', children: [{ id: 6, name: 'six of four' }] },
		]);

		// revision 1 is the child of 3, revision 2 the child of 4
		expect(revisionParentWrites).toStrictEqual([
			{ keys: [1], data: { parent: 3 } },
			{ keys: [2], data: { parent: 4 } },
		]);
	});

	it(oneLine`
		files the revision of a child under the parent naming it after a list
		naming it again writes no revision
	`, async () => {
		await new ItemsService('test', {
			knex: database,
			schema: parentSchema,
			accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
		}).createMany([
			{ id: 3, name: 'three', children: [{ id: 10, name: 'ten' }] },
			{ id: 4, name: 'four', children: [{ id: 10 }, { id: 10 }] },
			{ id: 11, name: 'eleven', children: [{ id: 10 }] },
		]);

		// revisions 1 to 3 are the child's, 4 to 6 the parents'; the second
		// { id: 10 } of 4 changes nothing, so it writes no revision
		expect(revisionParentWrites).toStrictEqual([
			{ keys: [1], data: { parent: 4 } },
			{ keys: [2], data: { parent: 5 } },
			{ keys: [3], data: { parent: 6 } },
		]);
	});

	it('refuses a child key that is not an integer, writing nothing', async () => {
		await expect(new ItemsService('test', { knex: database, schema: parentSchema })
			.createMany([
				{ id: 3, children: [5] },
				{ id: 4, children: [' 7'] },
			])).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'Primary key of children must be an integer instead of " 7"',
		}));

		await expect(database('test')
			.select('id')
			.orderBy('id'))
			.resolves.toStrictEqual([{ id: 1 }, { id: 2 }]);
	});

	it('refuses a bare child key no row holds, writing nothing', async () => {
		await expect(new ItemsService('test', { knex: database, schema: parentSchema })
			.createMany([
				{ id: 3, children: [5] },
				{ id: 4, children: [99] },
			])).rejects.toStrictEqual(new ForbiddenError({
			reason: oneLine`
				Could not find a 'children' record having the primary key 99 while
				processing O2M relation
			`,
		}));

		await expect(database('test')
			.select('id')
			.orderBy('id'))
			.resolves.toStrictEqual([{ id: 1 }, { id: 2 }]);
	});
});

describe('Services / Items / the nested M2O and A2O rows of several rows', () => {
	let database: Knex;
	let sqlStatements: string[];

	const rowSchema = new SchemaBuilder()
		.collection('test', (c) => {
			c.field('id').id();
			c.field('name').string();
			c.field('country').m2o('country');
			c.field('item').a2o(['post', 'page']);
		})
		.collection('country', (c) => {
			c.field('id').id();
			c.field('name').string();
		})
		.collection('post', (c) => {
			c.field('id').id();
			c.field('title').string();
		})
		.collection('page', (c) => {
			c.field('id').id();
			c.field('title').string();
		})
		.build();

	// the relational paths below load PayloadService's lazy `get-service.js` graph
	beforeAll(async () => {
		await import('../utils/get-service.js');
	}, 120_000);

	beforeEach(async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('test', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('country');
			table.string('item');
			table.string('collection');
		});

		await database.schema.createTable('country', (table) => {
			table.increments('id');
			table.string('name');
		});

		await database.schema.createTable('post', (table) => {
			table.increments('id');
			table.string('title');
		});

		await database.schema.createTable('page', (table) => {
			table.increments('id');
			table.string('title');
		});

		await database('country').insert([
			{ id: 1, name: 'Spain' },
			{ id: 2, name: 'Italy' },
		]);

		await database('post').insert([{ id: 1, title: 'Hello' }]);

		revisionWrites.length = 0;
		revisionParentWrites.length = 0;
		revisionParentCalls.length = 0;
		revisionIds.issued = 0;
		sqlStatements = [];

		database.on('query', (query: { sql: string }) => {
			sqlStatements.push(query.sql);
		});
	});

	afterEach(async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');
		await database.destroy();
	});

	it('links each created row to the country it nests', async () => {
		await expect(new ItemsService('test', { knex: database, schema: rowSchema })
			.createMany([
				{ id: 3, country: { name: 'France' } },
				{ id: 4, country: { id: 1, name: 'Spain renamed' } },
				{ id: 5, country: { id: 2 } },
				{ id: 6, country: { id: 8 } },
			])).resolves.toStrictEqual([3, 4, 5, 6]);

		await expect(database('test').select('id', 'country')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 3, country: 3 },
			{ id: 4, country: 1 },
			{ id: 5, country: 2 },
			{ id: 6, country: 8 },
		]);

		await expect(database('country').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'Spain renamed' },
			{ id: 2, name: 'Italy' },
			{ id: 3, name: 'France' },
			{ id: 8, name: null },
		]);
	});

	it(oneLine`
		writes the countries of every created row in one upsert, reading only
		the countries named by their key alone
	`, async () => {
		await new ItemsService('test', { knex: database, schema: rowSchema })
			.createMany([
				{ id: 3, country: { name: 'France' } },
				{ id: 4, country: { id: 1, name: 'Spain renamed' } },
				{ id: 5, country: { id: 2 } },
				{ id: 6, country: { id: 8 } },
			], { mutationBatching: 'minimizeMutations' });

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `country` where `id` in (?, ?)',
			'select `id` from `country` where `id` in (?, ?)',
			'update `country` set `name` = ? where `id` in (?)',
			'select sqlite_version() as version limit ?',
			'insert into `country` (`id`, `name`) select ? as `id`, ? as `name`'
				+ ' union all select ? as `id`, ? as `name` returning `id`',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`country`, `id`) select ? as `country`, ? as `id`'
				+ ' union all select ? as `country`, ? as `id`'
				+ ' union all select ? as `country`, ? as `id`'
				+ ' union all select ? as `country`, ? as `id` returning `id`',
			'COMMIT;',
		]);
	});

	it('writes the countries of every created row in the order sent', async () => {
		await new ItemsService('test', { knex: database, schema: rowSchema })
			.createMany([
				{ id: 3, country: { name: 'France' } },
				{ id: 4, country: { id: 1, name: 'Spain renamed' } },
				{ id: 5, country: { id: 2 } },
				{ id: 6, country: { id: 8 } },
			]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `country` where `id` in (?)',
			'insert into `country` (`name`) values (?) returning `id`',
			'update `country` set `name` = ? where `id` in (?)',
			'select `id` from `country` where `id` in (?, ?)',
			'select `id` from `country` where `id` in (?)',
			'insert into `country` (`id`) values (?) returning `id`',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`country`, `id`) select ? as `country`, ? as `id`'
				+ ' union all select ? as `country`, ? as `id`'
				+ ' union all select ? as `country`, ? as `id`'
				+ ' union all select ? as `country`, ? as `id` returning `id`',
			'COMMIT;',
		]);
	});

	it('upserts the items of all created rows once per collection', async () => {
		await expect(new ItemsService('test', { knex: database, schema: rowSchema })
			.createMany([
				{ id: 3, collection: 'post', item: { title: 'New post' } },
				{ id: 4, collection: 'page', item: { title: 'New page' } },
				{ id: 5, collection: 'post', item: { id: 1, title: 'Hello renamed' } },
			], { mutationBatching: 'minimizeMutations' }))
			.resolves.toStrictEqual([3, 4, 5]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `post` where `id` in (?)',
			'update `post` set `title` = ? where `id` in (?)',
			'insert into `post` (`title`) values (?) returning `id`',
			'insert into `page` (`title`) values (?) returning `id`',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`collection`, `id`, `item`)'
				+ ' select ? as `collection`, ? as `id`, ? as `item`'
				+ ' union all select ? as `collection`, ? as `id`, ? as `item`'
				+ ' union all select ? as `collection`, ? as `id`, ? as `item`'
				+ ' returning `id`',
			'COMMIT;',
		]);

		await expect(database('test').select('id', 'collection', 'item')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 3, collection: 'post', item: '2' },
			{ id: 4, collection: 'page', item: '1' },
			{ id: 5, collection: 'post', item: '1' },
		]);

		await expect(database('post').select('id', 'title')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, title: 'Hello renamed' },
			{ id: 2, title: 'New post' },
		]);
	});

	it('files the revision of each country under the row nesting it', async () => {
		await new ItemsService('test', {
			knex: database,
			schema: rowSchema,
			accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
		}).createMany([
			{ id: 3, name: 'three', country: { name: 'France' } },
			{ id: 4, name: 'four', country: { id: 1, name: 'Spain of four' } },
		]);

		// revision 1 is France's, of row 3; revision 2 Spain's, of row 4; 3 and 4
		// are the rows', linked by one update
		expect(revisionParentCalls).toStrictEqual([[
			{ keys: [1], data: { parent: 3 } },
			{ keys: [2], data: { parent: 4 } },
		]]);
	});

	it(oneLine`
		files the revision of each country under the row nesting it, the
		updated country written first under minimizeMutations
	`, async () => {
		await new ItemsService('test', {
			knex: database,
			schema: rowSchema,
			accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
		}).createMany([
			{ id: 3, name: 'three', country: { name: 'France' } },
			{ id: 4, name: 'four', country: { id: 1, name: 'Spain of four' } },
		], { mutationBatching: 'minimizeMutations' });

		// revision 1 is Spain's, of row 4; revision 2 France's, of row 3; 3 and 4
		// are the rows'
		expect(revisionParentWrites).toStrictEqual([
			{ keys: [2], data: { parent: 3 } },
			{ keys: [1], data: { parent: 4 } },
		]);
	});

	it('leaves a country two rows name with the later row\'s change', async () => {
		await new ItemsService('test', { knex: database, schema: rowSchema })
			.createMany([
				{ id: 3, country: { id: 1, name: 'Spain of three' } },
				{ id: 4, country: { id: 1, name: 'Spain of four' } },
			]);

		await expect(database('country').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'Spain of four' },
			{ id: 2, name: 'Italy' },
		]);
	});

	it(oneLine`
		creates a country two rows name by an unknown key alone once, and
		updates it from neither
	`, async () => {
		const countryUpdateFilter = vi.fn((payload) => payload);
		emitter.onFilter('country.items.update', countryUpdateFilter);

		try {
			await expect(new ItemsService('test', { knex: database, schema: rowSchema })
				.createMany([
					{ id: 3, country: { id: 8 } },
					{ id: 4, country: { id: 8 } },
				])).resolves.toStrictEqual([3, 4]);
		}
		finally {
			emitter.offFilter('country.items.update', countryUpdateFilter);
		}

		expect(countryUpdateFilter).not.toHaveBeenCalled();

		await expect(database('test').select('id', 'country')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 3, country: 8 },
			{ id: 4, country: 8 },
		]);
	});

	it.each([
		'preserveMutationOrder',
		'minimizeMutations',
		'disableBatching',
	] as const)(oneLine`
		creates a country a row writes and a later row names by its key
		alone once, and updates it from neither: %s
	`, async (mutationBatching) => {
		const countryUpdateFilter = vi.fn((payload) => payload);
		emitter.onFilter('country.items.update', countryUpdateFilter);

		try {
			await expect(new ItemsService('test', { knex: database, schema: rowSchema })
				.createMany([
					{ id: 3, country: { id: 8, name: 'Peru' } },
					{ id: 4, country: { id: 8 } },
				], { mutationBatching })).resolves.toStrictEqual([3, 4]);
		}
		finally {
			emitter.offFilter('country.items.update', countryUpdateFilter);
		}

		expect(countryUpdateFilter).not.toHaveBeenCalled();

		await expect(database('country').select('id', 'name')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'Spain' },
			{ id: 2, name: 'Italy' },
			{ id: 8, name: 'Peru' },
		]);
	});

	it(oneLine`
		links and files the country of a row behind one a filter hook
		cancelled under that row
	`, async () => {
		const cancelFirstRow = () => {
			return [null, { data: { id: 4, country: { id: 1, name: 'Spain' } } }];
		};

		emitter.onFilter('test.items.create', cancelFirstRow);

		try {
			await expect(new ItemsService('test', {
				knex: database,
				schema: rowSchema,
				accountability: { user: 'u1', role: 'r1', admin: true, app: true } as any,
			}).createMany([
				{ id: 3, name: 'three' },
				{ id: 4, country: { id: 1, name: 'Spain' } },
			], { allowFilterCancel: true })).resolves.toStrictEqual([null, 4]);
		}
		finally {
			emitter.offFilter('test.items.create', cancelFirstRow);
		}

		await expect(database('test').select('id', 'country')
			.orderBy('id')).resolves.toStrictEqual([{ id: 4, country: 1 }]);

		// revision 1 is Spain's, 2 the row's
		expect(revisionParentWrites).toStrictEqual([
			{ keys: [1], data: { parent: 2 } },
		]);
	});

	it('links a country named by another spelling of its key', async () => {
		await new ItemsService('test', { knex: database, schema: rowSchema })
			.createMany([{ id: 3, country: { id: '01' } }]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `country` where `id` in (?)',
			'insert into `test` (`country`, `id`) values (?, ?) returning `id`',
			'COMMIT;',
		]);

		await expect(database('test').select('id', 'country'))
			.resolves.toStrictEqual([{ id: 3, country: 1 }]);
	});

	it('writes the M2O and the A2O record a row nests together', async () => {
		await expect(new ItemsService('test', { knex: database, schema: rowSchema })
			.createMany([{
				id: 3,
				country: { name: 'France' },
				collection: 'post',
				item: { title: 'New post' },
			}])).resolves.toStrictEqual([3]);

		await expect(database('test').select('id', 'country', 'collection', 'item'))
			.resolves.toStrictEqual([
				{ id: 3, country: 3, collection: 'post', item: '2' },
			]);
	});

	it('fires the action of the A2O record a row nests', async () => {
		const postCreateAction = vi.fn();
		emitter.onAction('post.items.create', postCreateAction);

		try {
			await new ItemsService('test', { knex: database, schema: rowSchema })
				.createMany([
					{ id: 3, collection: 'post', item: { title: 'New post' } },
				]);
		}
		finally {
			emitter.offAction('post.items.create', postCreateAction);
		}

		expect(postCreateAction).toHaveBeenCalledOnce();
	});

	it('throws the preMutationError once a row passed its filter hooks', async () => {
		await expect(new ItemsService('test', { knex: database, schema: rowSchema })
			.createMany([{ id: 3 }], {
				preMutationError: new InvalidCredentialsError(),
			})).rejects.toStrictEqual(new InvalidCredentialsError());

		await expect(database('test').select('id')).resolves.toStrictEqual([]);
	});

	it('skips the preMutationError when a hook cancelled every row', async () => {
		const cancelEveryRow = () => [null];
		emitter.onFilter('test.items.create', cancelEveryRow);

		try {
			await expect(new ItemsService('test', { knex: database, schema: rowSchema })
				.createMany([{ id: 3 }], {
					allowFilterCancel: true,
					preMutationError: new InvalidCredentialsError(),
				})).resolves.toStrictEqual([null]);
		}
		finally {
			emitter.offFilter('test.items.create', cancelEveryRow);
		}
	});
});

describe('Services / Items / the nested M2O rows a foreign key orders', () => {
	let database: Knex;

	const cardSchema = new SchemaBuilder()
		.collection('card', (c) => {
			c.field('id').id();
			c.field('owner').m2o('person');
			c.field('reviewer').m2o('person');
			c.field('board').m2o('board');
			c.field('collection').string();
			c.field('item').a2o(['person', 'board']);
		})
		.collection('person', (c) => {
			c.field('id').id();
			c.field('name').string();
			c.field('board').m2o('board');
		})
		.collection('board', (c) => {
			c.field('id').id();
			c.field('name').string();
		})
		.build();

	// person.board → board and board.lead → person: a foreign key cycle
	const cycleSchema = new SchemaBuilder()
		.collection('card', (c) => {
			c.field('id').id();
			c.field('owner').m2o('person');
			c.field('board').m2o('board');
		})
		.collection('person', (c) => {
			c.field('id').id();
			c.field('name').string();
			c.field('board').m2o('board');
		})
		.collection('board', (c) => {
			c.field('id').id();
			c.field('name').string();
			c.field('lead').m2o('person');
		})
		.build();

	// the relational paths below load PayloadService's lazy `get-service.js` graph
	beforeAll(async () => {
		await import('../utils/get-service.js');
	}, 120_000);

	beforeEach(async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('board', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('lead').references('person.id');
		});

		await database.schema.createTable('person', (table) => {
			table.increments('id');
			table.string('name').notNullable();
			table.integer('board').references('board.id');
		});

		await database.schema.createTable('card', (table) => {
			table.increments('id');
			table.integer('owner').references('person.id');
			table.integer('reviewer').references('person.id');
			table.integer('board').references('board.id');
			table.string('collection');
			table.integer('item');
		});
	});

	afterEach(async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');
		await database.destroy();
	});

	it('writes the board a nested person names before that person', async () => {
		await expect(new ItemsService('card', { knex: database, schema: cardSchema })
			.createMany([
				{ id: 1, board: { id: 21, name: 'b' } },
				{ id: 2, owner: { id: 10, name: 'a', board: 21 } },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('person').select('id', 'name', 'board'))
			.resolves.toStrictEqual([{ id: 10, name: 'a', board: 21 }]);
	});

	it('writes an A2O board before the M2O person naming it', async () => {
		await expect(new ItemsService('card', { knex: database, schema: cardSchema })
			.createMany([
				{ id: 1, owner: { id: 10, name: 'a', board: 21 } },
				{ id: 2, collection: 'board', item: { id: 21, name: 'b' } },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('person').select('id', 'name', 'board'))
			.resolves.toStrictEqual([{ id: 10, name: 'a', board: 21 }]);
	});

	it('writes an A2O board before the A2O person naming it', async () => {
		await expect(new ItemsService('card', { knex: database, schema: cardSchema })
			.createMany([
				{ id: 1, collection: 'person', item: { id: 10, name: 'a', board: 21 } },
				{ id: 2, collection: 'board', item: { id: 21, name: 'b' } },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('person').select('id', 'name', 'board'))
			.resolves.toStrictEqual([{ id: 10, name: 'a', board: 21 }]);
	});

	it.each([
		'preserveMutationOrder',
		'minimizeMutations',
		'disableBatching',
	] as const)(oneLine`
		writes a board leading an existing person, then that person moving
		to the board, in row order: %s
	`, async (mutationBatching) => {
		await database('person').insert({ id: 10, name: 'old' });

		await expect(new ItemsService('card', { knex: database, schema: cycleSchema })
			.createMany([
				{ id: 1, board: { id: 21, name: 'b', lead: 10 } },
				{ id: 2, owner: { id: 10, name: 'a', board: 21 } },
			], { mutationBatching })).resolves.toStrictEqual([1, 2]);

		await expect(database('board').select('id', 'name', 'lead'))
			.resolves.toStrictEqual([{ id: 21, name: 'b', lead: 10 }]);

		await expect(database('person').select('id', 'name', 'board'))
			.resolves.toStrictEqual([{ id: 10, name: 'a', board: 21 }]);
	});

	it.each([
		'preserveMutationOrder',
		'minimizeMutations',
		'disableBatching',
	] as const)(oneLine`
		writes a person moving to an existing board, then that board led by
		the person, in row order: %s
	`, async (mutationBatching) => {
		await database('board').insert({ id: 21, name: 'b' });

		await expect(new ItemsService('card', { knex: database, schema: cycleSchema })
			.createMany([
				{ id: 1, owner: { id: 10, name: 'a', board: 21 } },
				{ id: 2, board: { id: 21, lead: 10 } },
			], { mutationBatching })).resolves.toStrictEqual([1, 2]);

		await expect(database('board').select('id', 'name', 'lead'))
			.resolves.toStrictEqual([{ id: 21, name: 'b', lead: 10 }]);

		await expect(database('person').select('id', 'name', 'board'))
			.resolves.toStrictEqual([{ id: 10, name: 'a', board: 21 }]);
	});

	it('links a person by its key alone that an A2O record writes', async () => {
		await expect(new ItemsService('card', { knex: database, schema: cardSchema })
			.createMany([
				{ id: 1, collection: 'person', item: { id: 7, name: 'written' } },
				{ id: 2, reviewer: { id: 7 } },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('card').select('id', 'reviewer', 'item')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, reviewer: null, item: 7 },
			{ id: 2, reviewer: 7, item: null },
		]);

		await expect(database('person').select('id', 'name'))
			.resolves.toStrictEqual([{ id: 7, name: 'written' }]);
	});

	it('links a person by its key alone that another field writes', async () => {
		await expect(new ItemsService('card', { knex: database, schema: cardSchema })
			.createMany([
				{ id: 1, reviewer: { id: 7, name: 'written' } },
				{ id: 2, owner: { id: 7 } },
			])).resolves.toStrictEqual([1, 2]);

		await expect(database('card').select('id', 'owner', 'reviewer')
			.orderBy('id')).resolves.toStrictEqual([
			{ id: 1, owner: null, reviewer: 7 },
			{ id: 2, owner: 7, reviewer: null },
		]);

		await expect(database('person').select('id', 'name'))
			.resolves.toStrictEqual([{ id: 7, name: 'written' }]);
	});

	it.each(['preserveMutationOrder', 'minimizeMutations'] as const)(oneLine`
		links an A2O person by its key alone that the M2O of its own row
		writes: %s
	`, async (mutationBatching) => {
		await expect(new ItemsService('card', { knex: database, schema: cardSchema })
			.createMany([
				{
					id: 1,
					owner: { id: 7, name: 'written' },
					collection: 'person',
					item: { id: 7 },
				},
			], { mutationBatching })).resolves.toStrictEqual([1]);

		await expect(database('card').select('id', 'owner', 'item'))
			.resolves.toStrictEqual([{ id: 1, owner: 7, item: 7 }]);

		await expect(database('person').select('id', 'name'))
			.resolves.toStrictEqual([{ id: 7, name: 'written' }]);
	});

	it.each(['preserveMutationOrder', 'minimizeMutations'] as const)(oneLine`
		refuses a board named by its key alone after a hook took over the
		record writing that key: %s
	`, async (mutationBatching) => {
		await database('board').insert({ id: 9, name: 'held' });

		const takeOverTaken = (entries: { data?: { name?: string } }[]) => {
			return entries.map((entry) => {
				return entry.data?.name === 'taken'
					? { key: 9 }
					: entry;
			});
		};

		emitter.onFilter('board.items.create', takeOverTaken);

		try {
			await expect(new ItemsService('card', {
				knex: database,
				schema: cardSchema,
			}).createMany([
				{ id: 1, board: { id: 7, name: 'taken' } },
				{ id: 2, board: { id: 7 } },
			], { mutationBatching })).rejects.toMatchObject({
				code: 'INVALID_FOREIGN_KEY',
				message: 'Invalid foreign key in collection "card".',
			});
		}
		finally {
			emitter.offFilter('board.items.create', takeOverTaken);
		}

		await expect(database('board').select('id', 'name'))
			.resolves.toStrictEqual([{ id: 9, name: 'held' }]);
	});

	it.each(['preserveMutationOrder', 'minimizeMutations'] as const)(oneLine`
		writes the records one row nests in a foreign key cycle in relation
		order, owner before board: %s
	`, async (mutationBatching) => {
		await database('board').insert({ id: 21, name: 'b' });

		await expect(new ItemsService('card', { knex: database, schema: cycleSchema })
			.createMany([{
				id: 1,
				owner: { id: 10, name: 'a', board: 21 },
				board: { id: 21, lead: 10 },
			}], { mutationBatching })).resolves.toStrictEqual([1]);

		await expect(database('board').select('id', 'name', 'lead'))
			.resolves.toStrictEqual([{ id: 21, name: 'b', lead: 10 }]);

		await expect(database('person').select('id', 'name', 'board'))
			.resolves.toStrictEqual([{ id: 10, name: 'a', board: 21 }]);
	});

	it.each(['preserveMutationOrder', 'minimizeMutations'] as const)(oneLine`
		writes the tag a team names before the member nesting that team, the
		member ↔ team cycle reached first through a region: %s
	`, async (mutationBatching) => {
		await database.schema.createTable('tag', (table) => {
			table.increments('id');
		});

		await database.schema.createTable('team', (table) => {
			table.increments('id');
			table.integer('leader').references('member.id');
			table.integer('tag').references('tag.id');
		});

		await database.schema.createTable('member', (table) => {
			table.increments('id');
			table.string('name');
			table.integer('team').references('team.id');
		});

		await database.schema.createTable('region', (table) => {
			table.increments('id');
			table.integer('team').references('team.id');
		});

		await database.schema.createTable('route', (table) => {
			table.increments('id');
			table.integer('region').references('region.id');
			table.integer('tag').references('tag.id');
			table.integer('member').references('member.id');
		});

		// region.team → team ↔ member, team.tag → tag: a depth-first walk
		// from region finishes member before tag
		await expect(new ItemsService('route', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('route', (c) => {
					c.field('id').id();
					c.field('region').m2o('region');
					c.field('tag').m2o('tag');
					c.field('member').m2o('member');
				})
				.collection('region', (c) => {
					c.field('id').id();
					c.field('team').m2o('team');
				})
				.collection('team', (c) => {
					c.field('id').id();
					c.field('leader').m2o('member');
					c.field('tag').m2o('tag');
				})
				.collection('member', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('team').m2o('team');
				})
				.collection('tag', (c) => {
					c.field('id').id();
				})
				.build(),
		})
			.createMany([{
				id: 1,
				region: { id: 4 },
				tag: { id: 5 },
				member: { id: 1, name: 'a', team: { id: 2, tag: 5 } },
			}], { mutationBatching })).resolves.toStrictEqual([1]);

		await expect(database('team').select('id', 'leader', 'tag'))
			.resolves.toStrictEqual([{ id: 2, leader: null, tag: 5 }]);

		await expect(database('member').select('id', 'name', 'team'))
			.resolves.toStrictEqual([{ id: 1, name: 'a', team: 2 }]);
	});

	it.each(['preserveMutationOrder', 'minimizeMutations'] as const)(oneLine`
		refuses a board of a foreign key cycle named by its key alone after a
		hook took over the record writing that key: %s
	`, async (mutationBatching) => {
		await database('board').insert({ id: 9, name: 'held' });

		const takeOverTaken = (entries: { data?: { name?: string } }[]) => {
			return entries.map((entry) => {
				return entry.data?.name === 'taken'
					? { key: 9 }
					: entry;
			});
		};

		emitter.onFilter('board.items.create', takeOverTaken);

		try {
			await expect(new ItemsService('card', {
				knex: database,
				schema: cycleSchema,
			}).createMany([
				{ id: 1, board: { id: 7, name: 'taken' } },
				{ id: 2, board: { id: 7 } },
				{ id: 3, owner: { id: 10, name: 'a' } },
			], { mutationBatching })).rejects.toMatchObject({
				code: 'INVALID_FOREIGN_KEY',
				message: 'Invalid foreign key in collection "card".',
			});
		}
		finally {
			emitter.offFilter('board.items.create', takeOverTaken);
		}

		await expect(database('board').select('id', 'name', 'lead'))
			.resolves.toStrictEqual([{ id: 9, name: 'held', lead: null }]);
	});

	it.each([
		'preserveMutationOrder',
		'minimizeMutations',
		'disableBatching',
	] as const)(oneLine`
		reports the path of the field nesting a record that fails
		validation: %s
	`, async (mutationBatching) => {
		const { processPayload: processForReal }
			= await vi.importActual<
				typeof import('../permissions/modules/process-payload/process-payload.js')
			>('../permissions/modules/process-payload/process-payload.js');

		vi.mocked(processPayload).mockImplementation(processForReal);

		try {
			await expect(new ItemsService('card', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('card', (c) => {
						c.field('id').id();
						c.field('owner').m2o('person');
						c.field('reviewer').m2o('person');
					})
					.collection('person', (c) => {
						c.field('id').id();

						c.field('name')
							.string()
							.options({ nullable: false });
					})
					.build(),
				accountability: { admin: true } as any,
			}).createMany([
				{ id: 1, owner: { name: 'a' }, reviewer: { name: null } },
			], { mutationBatching })).rejects.toMatchObject([{
				message: oneLine`
					Validation failed for field "name" at "reviewer".
					Value can't be null.
				`,
			}]);
		}
		finally {
			vi.mocked(processPayload).mockImplementation(async ({ payload }) => {
				return payload;
			});
		}
	});
});

describe('updateBatch on postgres', () => {
	const postsSchema = new SchemaBuilder()
		.collection('posts', (c) => {
			c.field('id').id();
			c.field('title').string();
			c.field('status').string();
			c.field('published').timestamp();
			c.field('views').integer();
			c.field('meta').json();
		})
		.build();

	let pgDatabase: Knex;
	let pgTracker: Tracker;

	beforeAll(() => {
		pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });

		// `dialect` makes a pg client instance the prototype of MockClient, so
		// every transaction client inherits its `_events` and a savepoint
		// re-emits 'query' to itself forever.
		delete Object.getPrototypeOf(MockClient.prototype)._events;

		pgTracker = createTracker(pgDatabase);
	});

	beforeEach(() => {
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');
	});

	afterEach(() => {
		pgTracker.reset();
		vi.unstubAllEnvs();
	});

	it('writes rows setting the same columns in one statement', async () => {
		pgTracker.on.any('posts').response({});

		const keys = await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).updateBatch([
			{ id: 1, title: 'first' },
			{ id: 2, title: 'second' },
			{ id: 3, title: 'third' },
		]);

		expect(keys).toEqual([1, 2, 3]);

		expect(pgTracker.history.all).toEqual([
			expect.objectContaining({
				sql: oneLine`
					update "posts" set "title" = "v"."title"
					from jsonb_populate_recordset(null::"posts", $1) as "v"
					where "posts"."id" = "v"."id"
				`,
				bindings: [
					'[{"title":"first","id":1},{"title":"second","id":2},'
					+ '{"title":"third","id":3}]',
				],
			}),
		]);
	});

	it('writes each run of side-by-side groups in its own statement', async () => {
		pgTracker.on.any('posts').response({});

		await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).updateBatch([
			{ id: 1, title: 'first' },
			{ id: 2, title: 'second' },
			{ id: 3, status: 'draft' },
			{ id: 1, title: 'again' },
		], { onRepeatedPk: 'lastWins' });

		expect(pgTracker.history.all).toEqual([
			expect.objectContaining({
				bindings: ['[{"title":"first","id":1},{"title":"second","id":2}]'],
			}),
			expect.objectContaining({
				sql: 'update "posts" set "status" = $1 where "id" in ($2)',
				bindings: ['draft', 3],
			}),
			expect.objectContaining({
				sql: 'update "posts" set "title" = $1 where "id" in ($2)',
				bindings: ['again', 1],
			}),
		]);
	});

	it('writes a timestamp as the local time node-pg would bind', async () => {
		vi.stubEnv('TZ', 'Europe/Paris');
		pgTracker.on.any('posts').response({});

		await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).updateBatch([
			{ id: 1, published: '2026-10-24T10:00:00.000Z' },
			{ id: 2, published: '2026-10-24T11:00:00.000Z' },
		]);

		expect(pgTracker.history.all).toEqual([
			expect.objectContaining({
				bindings: [
					'[{"published":"2026-10-24T12:00:00.000+02:00","id":1},'
					+ '{"published":"2026-10-24T13:00:00.000+02:00","id":2}]',
				],
			}),
		]);
	});

	it('writes a number into a string field as node-pg would bind it', async () => {
		pgTracker.on.any('posts').response({});

		await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).updateBatch([
			{ id: 1, title: 1e-7 },
			{ id: 2, title: 1e21 },
		]);

		expect(pgTracker.history.all).toEqual([
			expect.objectContaining({
				bindings: ['[{"title":"1e-7","id":1},{"title":"1e+21","id":2}]'],
			}),
		]);
	});

	it('writes a number into an integer field as a JSON number', async () => {
		pgTracker.on.any('posts').response({});

		await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).updateBatch([
			{ id: 1, views: 10 },
			{ id: 2, views: 20 },
		]);

		expect(pgTracker.history.all).toEqual([
			expect.objectContaining({
				bindings: ['[{"views":10,"id":1},{"views":20,"id":2}]'],
			}),
		]);
	});

	it('writes the groups one by one on a dialect without a json batch', async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('cockroachdb');
		pgTracker.on.any('posts').response({});

		await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).updateBatch([
			{ id: 1, title: 'first' },
			{ id: 2, title: 'second' },
		]);

		expect(pgTracker.history.all).toEqual([
			expect.objectContaining({
				sql: 'update "posts" set "title" = $1 where "id" in ($2)',
				bindings: ['first', 1],
			}),
			expect.objectContaining({
				sql: 'update "posts" set "title" = $1 where "id" in ($2)',
				bindings: ['second', 2],
			}),
		]);
	});

	it('leaves a field the rows set to undefined as it is', async () => {
		pgTracker.on.any('posts').response({});

		await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).updateBatch([
			{ id: 1, title: 'first', status: undefined },
			{ id: 2, title: 'second', status: undefined },
		]);

		expect(pgTracker.history.all).toEqual([
			expect.objectContaining({
				sql: oneLine`
					update "posts" set "title" = "v"."title"
					from jsonb_populate_recordset(null::"posts", $1) as "v"
					where "posts"."id" = "v"."id"
				`,
				bindings: ['[{"title":"first","id":1},{"title":"second","id":2}]'],
			}),
		]);
	});

	it(oneLine`
		writes the groups one by one when a permission preset sets a json field
	`, async () => {
		vi.mocked(processPayload).mockImplementation(async ({ payload }) => {
			return { ...payload, meta: { origin: 'preset' } };
		});

		pgTracker.on.select('posts').response([]);
		pgTracker.on.any('posts').response({});

		try {
			await new ItemsService('posts', {
				knex: pgDatabase,
				schema: postsSchema,
				accountability: { user: 'u1', role: 'r1', admin: false, app: true } as any,
			}).updateBatch([
				{ id: 1, title: 'first' },
				{ id: 2, title: 'second' },
			]);
		}
		finally {
			vi.mocked(processPayload).mockImplementation(async ({ payload }) => {
				return payload;
			});
		}

		expect(pgTracker.history.all).toEqual(expect.arrayContaining([
			expect.objectContaining({
				sql: 'update "posts" set "title" = $1, "meta" = $2 where "id" in ($3)',
				bindings: ['first', '{"origin":"preset"}', 1],
			}),
			expect.objectContaining({
				sql: 'update "posts" set "title" = $1, "meta" = $2 where "id" in ($3)',
				bindings: ['second', '{"origin":"preset"}', 2],
			}),
		]));
	});

	it(oneLine`
		writes the groups one by one when the batch breaks a unique constraint
	`, async () => {
		const uniqueError: any = new Error(
			'duplicate key value violates unique constraint "posts_title_unique"',
		);

		uniqueError.code = '23505';

		pgTracker.on.any(/jsonb_populate_recordset/).simulateError(uniqueError);

		pgTracker.on.any('posts').response({});

		const keys = await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).updateBatch([
			{ id: 1, title: 'first' },
			{ id: 2, title: 'second' },
		]);

		expect(keys).toEqual([1, 2]);

		expect(pgTracker.history.all).toEqual([
			expect.objectContaining({
				bindings: ['[{"title":"first","id":1},{"title":"second","id":2}]'],
			}),
			expect.objectContaining({
				sql: 'update "posts" set "title" = $1 where "id" in ($2)',
				bindings: ['first', 1],
			}),
			expect.objectContaining({
				sql: 'update "posts" set "title" = $1 where "id" in ($2)',
				bindings: ['second', 2],
			}),
		]);
	});

	it(oneLine`
		raises any other batch error without writing the groups one by one
	`, async () => {
		const notNullError: any = new Error(oneLine`
			null value in column "title" of relation "posts" violates not-null
			constraint
		`);

		notNullError.code = '23502';
		notNullError.table = 'posts';
		notNullError.column = 'title';

		pgTracker.on.any(/jsonb_populate_recordset/).simulateError(notNullError);
		pgTracker.on.any('posts').response({});

		await expect(new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).updateBatch([
			{ id: 1, title: 'first' },
			{ id: 2, title: 'second' },
		])).rejects.toThrow(new NotNullViolationError({
			collection: 'posts',
			field: 'title',
		}));

		expect(pgTracker.history.all).toEqual([
			expect.objectContaining({
				bindings: ['[{"title":"first","id":1},{"title":"second","id":2}]'],
			}),
		]);
	});
});

describe('upsertMany on postgres', () => {
	const postsSchema = new SchemaBuilder()
		.collection('posts', (c) => {
			c.field('id').id();
			c.field('title').string();

			c.field('slug')
				.string()
				.options({ inUniqueIndex: true });
		})
		.build();

	let pgDatabase: Knex;
	let pgTracker: Tracker;

	beforeAll(() => {
		pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
		delete Object.getPrototypeOf(MockClient.prototype)._events;
		pgTracker = createTracker(pgDatabase);
	});

	beforeEach(() => {
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');
	});

	afterEach(() => {
		pgTracker.reset();
	});

	it('locks the rows it finds until the run commits', async () => {
		pgTracker.on.select('posts').response([{ id: 1 }]);
		pgTracker.on.update('posts').response(1);
		pgTracker.on.insert('posts').response([{ id: 2 }]);
		pgTracker.on.any('posts').response([]);

		const upsertedKeys = await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).upsertMany([{ id: 1, title: 'uno' }, { id: 2, title: 'dos' }]);

		expect(upsertedKeys).toEqual([1, 2]);

		expect(pgTracker.history.select[0]).toMatchObject({
			sql: 'select "id" from "posts" where "id" in ($1, $2) for no key update',
			bindings: [1, 2],
		});
	});

	it('locks them FOR UPDATE where FOR NO KEY UPDATE is not taken', async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('cockroachdb');

		pgTracker.on.select('posts').response([{ id: 1 }]);
		pgTracker.on.update('posts').response(1);
		pgTracker.on.any('posts').response([]);

		const upsertedKeys = await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).upsertMany([{ id: 1, title: 'uno' }]);

		expect(upsertedKeys).toEqual([1]);

		expect(pgTracker.history.select[0]).toMatchObject({
			sql: 'select "id" from "posts" where "id" in ($1) for update',
			bindings: [1],
		});
	});

	it('locks them FOR UPDATE when the run writes a unique column', async () => {
		pgTracker.on.select('posts').response([{ id: 1 }]);
		pgTracker.on.update('posts').response(1);
		pgTracker.on.any('posts').response([]);

		const upsertedKeys = await new ItemsService('posts', {
			knex: pgDatabase,
			schema: postsSchema,
		}).upsertMany([{ id: 1, slug: 'new' }]);

		expect(upsertedKeys).toEqual([1]);

		expect(pgTracker.history.select[0]).toMatchObject({
			sql: 'select "id" from "posts" where "id" in ($1) for update',
			bindings: [1],
		});
	});

	it('locks them FOR NO KEY UPDATE when the key is in a unique index', async () => {
		pgTracker.on.select('posts').response([{ id: 1 }]);
		pgTracker.on.update('posts').response(1);
		pgTracker.on.any('posts').response([]);

		const upsertedKeys = await new ItemsService('posts', {
			knex: pgDatabase,
			schema: new SchemaBuilder()
				.collection('posts', (c) => {
					c.field('id')
						.id()
						.options({ inUniqueIndex: true });

					c.field('title').string();
				})
				.build(),
		}).upsertMany([{ id: 1, title: 'uno' }]);

		expect(upsertedKeys).toEqual([1]);

		expect(pgTracker.history.select[0]).toMatchObject({
			sql: 'select "id" from "posts" where "id" in ($1) for no key update',
			bindings: [1],
		});
	});
});

describe('Services / Items / mutationBatching', () => {
	let database: Knex;
	let sqlStatements: string[];
	let hookCalls: unknown[];

	const recordCreateFilter = (entries: CreateEntry[]) => {
		hookCalls.push(['create filter', entries]);

		return entries;
	};

	const recordUpdateFilter = (groups: UpdateGroup[]) => {
		hookCalls.push(['update filter', groups]);

		return groups;
	};

	const recordCreateAction = (meta: Record<string, unknown>) => {
		hookCalls.push(['create action', meta['keys']]);
	};

	const recordUpdateAction = (meta: Record<string, unknown>) => {
		hookCalls.push(['update action', meta['payload']]);
	};

	// the nested write loads PayloadService's lazy `get-service.js` graph
	beforeAll(async () => {
		await import('../utils/get-service.js');
	}, 120_000);

	beforeEach(async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('sqlite');

		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('test', (table) => {
			table.increments('id');
			table.string('name').unique();
		});

		await database('test').insert([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);

		sqlStatements = [];
		hookCalls = [];

		database.on('query', (query: { sql: string }) => {
			sqlStatements.push(query.sql);
		});

		emitter.onFilter('test.items.create', recordCreateFilter);
		emitter.onFilter('test.items.update', recordUpdateFilter);
		emitter.onAction('test.items.create', recordCreateAction);
		emitter.onAction('test.items.update', recordUpdateAction);
	});

	afterEach(async () => {
		emitter.offFilter('test.items.create', recordCreateFilter);
		emitter.offFilter('test.items.update', recordUpdateFilter);
		emitter.offAction('test.items.create', recordCreateAction);
		emitter.offAction('test.items.update', recordUpdateAction);
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');
		await database.destroy();
	});

	it('minimizeMutations writes every update, then every create', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 1, name: 'uno' },
			{ id: 3, name: 'three' },
			{ id: 2, name: 'dos' },
			{ id: 4, name: 'four' },
		], { mutationBatching: 'minimizeMutations' }))
			.resolves.toStrictEqual([1, 3, 2, 4]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `test` where `id` in (?, ?, ?, ?)',
			'update `test` set `name` = ? where `id` in (?)',
			'update `test` set `name` = ? where `id` in (?)',
			'select sqlite_version() as version limit ?',
			'insert into `test` (`id`, `name`) select ? as `id`, ? as `name` '
			+ 'union all select ? as `id`, ? as `name` returning `id`',
			'COMMIT;',
		]);

		expect(hookCalls).toStrictEqual([
			['update filter', [
				{ data: { name: 'uno' }, keys: [1] },
				{ data: { name: 'dos' }, keys: [2] },
			]],
			['create filter', [
				{ data: { id: 3, name: 'three' } },
				{ data: { id: 4, name: 'four' } },
			]],
			['update action', [
				{ data: { name: 'uno' }, keys: [1] },
				{ data: { name: 'dos' }, keys: [2] },
			]],
			['create action', [3, 4]],
		]);
	});

	it('preserveMutationOrder writes in payload order, actions last', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 1, name: 'uno' },
			{ id: 3, name: 'three' },
			{ id: 2, name: 'dos' },
			{ id: 4, name: 'four' },
		], { mutationBatching: 'preserveMutationOrder' }))
			.resolves.toStrictEqual([1, 3, 2, 4]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `test` where `id` in (?, ?, ?, ?)',
			'update `test` set `name` = ? where `id` in (?)',
			'insert into `test` (`id`, `name`) values (?, ?) returning `id`',
			'update `test` set `name` = ? where `id` in (?)',
			'insert into `test` (`id`, `name`) values (?, ?) returning `id`',
			'COMMIT;',
		]);

		expect(hookCalls).toStrictEqual([
			['update filter', [{ data: { name: 'uno' }, keys: [1] }]],
			['create filter', [{ data: { id: 3, name: 'three' } }]],
			['update filter', [{ data: { name: 'dos' }, keys: [2] }]],
			['create filter', [{ data: { id: 4, name: 'four' } }]],
			['update action', [{ data: { name: 'uno' }, keys: [1] }]],
			['create action', [3]],
			['update action', [{ data: { name: 'dos' }, keys: [2] }]],
			['create action', [4]],
		]);
	});

	it('preserveMutationOrder writes same-kind neighbours together', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'dos' },
			{ id: 3, name: 'three' },
		], { mutationBatching: 'preserveMutationOrder' }))
			.resolves.toStrictEqual([1, 2, 3]);

		expect(hookCalls).toStrictEqual([
			['update filter', [
				{ data: { name: 'uno' }, keys: [1] },
				{ data: { name: 'dos' }, keys: [2] },
			]],
			['create filter', [{ data: { id: 3, name: 'three' } }]],
			['update action', [
				{ data: { name: 'uno' }, keys: [1] },
				{ data: { name: 'dos' }, keys: [2] },
			]],
			['create action', [3]],
		]);
	});

	it('disableBatching upserts one payload at a time, hooks included', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 1, name: 'uno' },
			{ id: 3, name: 'three' },
			{ id: 2, name: 'dos' },
			{ id: 4, name: 'four' },
		], { mutationBatching: 'disableBatching' }))
			.resolves.toStrictEqual([1, 3, 2, 4]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `test` where `id` in (?)',
			'update `test` set `name` = ? where `id` in (?)',
			'select `id` from `test` where `id` in (?)',
			'insert into `test` (`id`, `name`) values (?, ?) returning `id`',
			'select `id` from `test` where `id` in (?)',
			'update `test` set `name` = ? where `id` in (?)',
			'select `id` from `test` where `id` in (?)',
			'insert into `test` (`id`, `name`) values (?, ?) returning `id`',
			'COMMIT;',
		]);

		expect(hookCalls).toStrictEqual([
			['update filter', [{ data: { name: 'uno' }, keys: [1] }]],
			['create filter', [{ data: { id: 3, name: 'three' } }]],
			['update filter', [{ data: { name: 'dos' }, keys: [2] }]],
			['create filter', [{ data: { id: 4, name: 'four' } }]],
			['update action', [{ data: { name: 'uno' }, keys: [1] }]],
			['create action', [3]],
			['update action', [{ data: { name: 'dos' }, keys: [2] }]],
			['create action', [4]],
		]);
	});

	it('minimizeMutations frees a unique value before creating it', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 3, name: 'one' },
			{ id: 1, name: 'uno' },
		], { mutationBatching: 'minimizeMutations' }))
			.resolves.toStrictEqual([3, 1]);

		await expect(database('test').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'two' },
			{ id: 3, name: 'one' },
		]);
	});

	it.each(['preserveMutationOrder', 'disableBatching'] as const)(
		'%s refuses a create taking a unique value a later update frees',
		async (mutationBatching) => {
			const service = new ItemsService('test', { knex: database, schema });

			await expect(service.upsertMany([
				{ id: 3, name: 'one' },
				{ id: 1, name: 'uno' },
			], { mutationBatching })).rejects.toStrictEqual(new RecordNotUniqueError({
				collection: 'test',
				field: 'name',
				value: 'one',
			}));

			await expect(database('test').orderBy('id')).resolves.toStrictEqual([
				{ id: 1, name: 'one' },
				{ id: 2, name: 'two' },
			]);
		},
	);

	it('refuses a create taking a value a later update frees by default', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 3, name: 'one' },
			{ id: 1, name: 'uno' },
		])).rejects.toStrictEqual(new RecordNotUniqueError({
			collection: 'test',
			field: 'name',
			value: 'one',
		}));

		await expect(database('test').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: 'one' },
			{ id: 2, name: 'two' },
		]);
	});

	it('passes minimizeMutations down to a nested O2M upsert', async () => {
		await database.schema.createTable('children', (table) => {
			table.increments('id');
			table.string('name').unique();
			table.integer('parent_id');
		});

		await database('children').insert({ id: 6, name: 'six', parent_id: 1 });

		await expect(new ItemsService('test', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('test', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('children').o2m('children', 'parent_id');
				})
				.collection('children', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent_id').m2o('test');
				})
				.build(),
		})
			.updateOne(1, {
				children: [{ id: 9, name: 'six' }, { id: 6, name: 'sixty' }],
			}, { mutationBatching: 'minimizeMutations' }))
			.resolves.toBe(1);

		await expect(database('children').orderBy('id')).resolves.toStrictEqual([
			{ id: 6, name: 'sixty', parent_id: 1 },
			{ id: 9, name: 'six', parent_id: 1 },
		]);
	});

	it('creates a row before a record nested in a later row names it', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('ref')
				.references('id')
				.inTable('refs');
		});

		await database.schema.createTable('refs', (table) => {
			table.integer('id').primary();

			table.integer('entry')
				.references('id')
				.inTable('entries');
		});

		sqlStatements = [];

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('ref').m2o('refs');
				})
				.collection('refs', (c) => {
					c.field('id').id();
					c.field('entry').m2o('entries');
				})
				.build(),
		})
			.createMany([{ id: 1 }, { id: 2, ref: { id: 9, entry: 1 } }]))
			.resolves.toStrictEqual([1, 2]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'insert into `entries` (`id`) values (?) returning `id`',
			'select `id` from `refs` where `id` in (?)',
			'insert into `refs` (`entry`, `id`) values (?, ?) returning `id`',
			'insert into `entries` (`id`, `ref`) values (?, ?) returning `id`',
			'COMMIT;',
		]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, ref: null },
			{ id: 2, ref: 9 },
		]);

		await expect(database('refs')).resolves.toStrictEqual([
			{ id: 9, entry: 1 },
		]);
	});

	it('keeps one insert when no nested record names a row of the batch', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('ref')
				.references('id')
				.inTable('refs');
		});

		await database.schema.createTable('refs', (table) => {
			table.integer('id').primary();

			table.integer('entry')
				.references('id')
				.inTable('entries');
		});

		sqlStatements = [];

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('ref').m2o('refs');
				})
				.collection('refs', (c) => {
					c.field('id').id();
					c.field('entry').m2o('entries');
				})
				.build(),
		})
			.createMany([{ id: 1, ref: null }, { id: 2, ref: { id: 9 } }]))
			.resolves.toStrictEqual([1, 2]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'select `id` from `refs` where `id` in (?)',
			'select `id` from `refs` where `id` in (?)',
			'insert into `refs` (`id`) values (?) returning `id`',
			'select sqlite_version() as version limit ?',
			'insert into `entries` (`id`, `ref`) select ? as `id`, ? as `ref` '
			+ 'union all select ? as `id`, ? as `ref` returning `id`',
			'COMMIT;',
		]);
	});

	it('refuses a nested one-to-many create that is no list', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('ref')
				.references('id')
				.inTable('refs');
		});

		await database.schema.createTable('refs', (table) => {
			table.integer('id').primary();

			table.integer('entry')
				.references('id')
				.inTable('entries');
		});

		sqlStatements = [];

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('ref').m2o('refs');
				})
				.collection('refs', (c) => {
					c.field('id').id();
					c.field('entry').m2o('entries');
					c.field('entries').o2m('entries', 'ref');
				})
				.build(),
		})
			.createMany([
				{ id: 1 },
				{ id: 2, ref: { id: 9, entries: { create: null } } },
			]))
			.rejects.toMatchObject({
				message: 'Invalid payload. Invalid one-to-many update structure: '
					+ '"create" must be an array.',
			});
	});

	it('keeps one insert when nested children name no batch row', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('ref')
				.references('id')
				.inTable('refs');
		});

		await database.schema.createTable('refs', (table) => {
			table.integer('id').primary();

			table.integer('entry')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert({ id: 3 });

		sqlStatements = [];

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('ref').m2o('refs');
				})
				.collection('refs', (c) => {
					c.field('id').id();
					c.field('entry').m2o('entries');
					c.field('entries').o2m('entries', 'ref');
				})
				.build(),
		})
			.createMany([
				{ id: 1, ref: null },
				{ id: 2, ref: { id: 9, entries: [3, { id: 4 }] } },
			]))
			.resolves.toStrictEqual([1, 2]);

		expect(sqlStatements).toContain(
			'insert into `entries` (`id`, `ref`) select ? as `id`, ? as `ref` '
			+ 'union all select ? as `id`, ? as `ref` returning `id`',
		);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, ref: null },
			{ id: 2, ref: 9 },
			{ id: 3, ref: 9 },
			{ id: 4, ref: 9 },
		]);
	});

	it('inserts a row its earlier row names in an earlier chunk', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		env['DB_BATCH_INSERT_CHUNK_SIZE'] = 1;

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('parent').m2o('entries');
					})
					.build(),
			})
				.createMany([{ id: 1, parent: 2 }, { id: 2 }]))
				.resolves.toStrictEqual([1, 2]);
		}
		finally {
			delete env['DB_BATCH_INSERT_CHUNK_SIZE'];
		}

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: 2 },
			{ id: 2, parent: null },
		]);
	});

	it('inserts first a later row named by another spelling of its key', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		env['DB_BATCH_INSERT_CHUNK_SIZE'] = 1;

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('parent').m2o('entries');
					})
					.build(),
			})
				.createMany([{ id: 1, parent: '02' }, { id: 2 }]))
				.resolves.toStrictEqual([1, 2]);
		}
		finally {
			delete env['DB_BATCH_INSERT_CHUNK_SIZE'];
		}

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: 2 },
			{ id: 2, parent: null },
		]);
	});

	it('creates a row before an earlier row nests its key', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany([{ id: 1, parent: { id: 2 } }, { id: 2 }]))
			.resolves.toStrictEqual([1, 2]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: 2 },
			{ id: 2, parent: null },
		]);
	});

	it('updates a row with the fields an earlier row nests it with', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany([
				{ id: 1, parent: { id: 2, name: 'nested' } },
				{ id: 2, name: 'row' },
			]))
			.resolves.toStrictEqual([1, 2]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: 2 },
			{ id: 2, name: 'nested', parent: null },
		]);
	});

	it('keeps the payload order of rows naming each other', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany([{ id: 1, parent: 2 }, { id: 2, parent: 1 }]))
			.resolves.toStrictEqual([1, 2]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: 2 },
			{ id: 2, parent: 1 },
		]);
	});

	it('writes the rows of a cycle together after the rows they name', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		env['DB_BATCH_INSERT_CHUNK_SIZE'] = 2;

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('parent').m2o('entries');
					})
					.build(),
			})
				.createMany([
					{ id: 3, parent: 4 },
					{ id: 1, parent: 2 },
					{ id: 2, parent: 1 },
					{ id: 4 },
				]))
				.resolves.toStrictEqual([3, 1, 2, 4]);
		}
		finally {
			delete env['DB_BATCH_INSERT_CHUNK_SIZE'];
		}

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: 2 },
			{ id: 2, parent: 1 },
			{ id: 3, parent: 4 },
			{ id: 4, parent: null },
		]);
	});

	it('inserts a cycle a chunk would cut in the next chunk', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		env['DB_BATCH_INSERT_CHUNK_SIZE'] = 2;

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('parent').m2o('entries');
					})
					.build(),
			})
				.createMany([
					{ id: 5 },
					{ id: 1, parent: 2 },
					{ id: 2, parent: 1 },
				]))
				.resolves.toStrictEqual([5, 1, 2]);
		}
		finally {
			delete env['DB_BATCH_INSERT_CHUNK_SIZE'];
		}

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: 2 },
			{ id: 2, parent: 1 },
			{ id: 5, parent: null },
		]);
	});

	it('inserts a cycle longer than a chunk in one statement', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		env['DB_BATCH_INSERT_CHUNK_SIZE'] = 2;

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('parent').m2o('entries');
					})
					.build(),
			})
				.createMany([
					{ id: 1, parent: 2 },
					{ id: 2, parent: 3 },
					{ id: 3, parent: 1 },
				]))
				.resolves.toStrictEqual([1, 2, 3]);
		}
		finally {
			delete env['DB_BATCH_INSERT_CHUNK_SIZE'];
		}

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: 2 },
			{ id: 2, parent: 3 },
			{ id: 3, parent: 1 },
		]);
	});

	it('refuses a cycle past the Postgres bind parameters', async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.integer('parent');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			// a cycle of 32768 rows, 2 values each
			.createMany(Array.from({ length: 32768 }, (_, rowIndex) => {
				return { id: rowIndex + 1, parent: (rowIndex + 1) % 32768 + 1 };
			})))
			.rejects.toMatchObject({
				message: 'Invalid payload. Rows 1, 2, 3, 4, 5, 6, 7, 8, 9, 10'
					+ ' and 32758 more name each other in a cycle, so they are'
					+ ' inserted in one statement, whose 65536 bind parameters'
					+ ' pass the 65535 of Postgres.',
			});

		await expect(database('entries')).resolves.toStrictEqual([]);
	});

	it('refuses a chunk past the Postgres bind parameters', async () => {
		vi.mocked(getDatabaseClient).mockReturnValue('postgres');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.integer('parent');
		});

		env['DB_BATCH_INSERT_CHUNK_SIZE'] = 40000;

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('parent').m2o('entries');
					})
					.build(),
			})
				// 32768 rows, 2 values each
				.createMany(Array.from({ length: 32768 }, (_, rowIndex) => {
					return { id: rowIndex + 1, parent: null };
				})))
				.rejects.toMatchObject({
					message: 'Invalid payload. Inserting 32768 rows in one statement'
						+ ' takes 65536 bind parameters, past the 65535 of Postgres;'
						+ ' send fewer rows or lower DB_BATCH_INSERT_CHUNK_SIZE.',
				});
		}
		finally {
			delete env['DB_BATCH_INSERT_CHUNK_SIZE'];
		}

		await expect(database('entries')).resolves.toStrictEqual([]);
	});

	it('refuses a DB_BATCH_INSERT_CHUNK_SIZE below 1', async () => {
		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
		});

		env['DB_BATCH_INSERT_CHUNK_SIZE'] = 0;

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
					})
					.build(),
			})
				.createMany([{ id: 1 }, { id: 2 }]))
				.rejects.toMatchObject({
					message: 'DB_BATCH_INSERT_CHUNK_SIZE is 0, it must be 1 or more',
				});
		}
		finally {
			delete env['DB_BATCH_INSERT_CHUNK_SIZE'];
		}

		await expect(database('entries')).resolves.toStrictEqual([]);
	});

	it('runs a subclass createMany once for a reordered batch', async () => {
		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.integer('parent');
		});

		const overrideCalls: unknown[] = [];

		class RecordingService extends ItemsService {
			constructor(options: AbstractServiceOptions) {
				super('entries', options);
			}

			override async createMany(
				data: Partial<Item>[],
				opts?: MutationOptions,
			): Promise<PrimaryKey[]> {
				overrideCalls.push(data);

				return await super.createMany(data, opts);
			}
		}

		await expect(new RecordingService({
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany([{ id: 1, parent: 2 }, { id: 2 }]))
			.resolves.toStrictEqual([1, 2]);

		expect(overrideCalls).toStrictEqual([
			[{ id: 1, parent: 2 }, { id: 2 }],
		]);
	});

	it('nestedUpdates refuse: refuses a nested record updating a row', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert({ id: 2, name: 'row' });

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany(
				[{ id: 1, parent: { id: 2, name: 'nested' } }],
				{ nestedUpdates: 'refuse' },
			))
			.rejects
			.toThrow(new InvalidPayloadError({
				reason: 'Record 2 of "entries" is nested with fields besides its key,'
					+ ' refused by nestedUpdates=refuse',
			}));

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 2, name: 'row', parent: null },
		]);
	});

	it('nestedUpdates skip: names the row a nested record would update', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert({ id: 2, name: 'row' });

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany(
				[{ id: 1, parent: { id: 2, name: 'nested' } }],
				{ nestedUpdates: 'skip' },
			))
			.resolves.toStrictEqual([1]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: 2 },
			{ id: 2, name: 'row', parent: null },
		]);
	});

	it('nestedUpdates refuse: still creates a nested record', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany(
				[{ id: 1, parent: { id: 2, name: 'nested' } }],
				{ nestedUpdates: 'refuse' },
			))
			.resolves.toStrictEqual([1]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: 2 },
			{ id: 2, name: 'nested', parent: null },
		]);
	});

	it('nestedUpdates refuse: refuses a batch row nested', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany(
				[
					{ id: 1, parent: { id: 2, name: 'nested' } },
					{ id: 2, name: 'row' },
				],
				{ nestedUpdates: 'refuse' },
			))
			.rejects
			.toThrow(new InvalidPayloadError({
				reason: 'Record 2 of "entries" is nested with fields besides its key,'
					+ ' refused by nestedUpdates=refuse',
			}));

		await expect(database('entries')).resolves.toStrictEqual([]);
	});

	it('nestedUpdates skip: keeps the fields of a batch row nested', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany(
				[
					{ id: 1, parent: { id: 2, name: 'nested' } },
					{ id: 2, name: 'row' },
				],
				{ nestedUpdates: 'skip' },
			))
			.resolves.toStrictEqual([1, 2]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: 2 },
			{ id: 2, name: 'row', parent: null },
		]);
	});

	it('nestedUpdates skip: names a row two levels deep', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert({ id: 2, name: 'row' });

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
				})
				.build(),
		})
			.createMany(
				[{ id: 1, parent: { id: 3, parent: { id: 2, name: 'nested' } } }],
				{ nestedUpdates: 'skip' },
			))
			.resolves.toStrictEqual([1]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: 3 },
			{ id: 2, name: 'row', parent: null },
			{ id: 3, name: null, parent: 2 },
		]);
	});

	it('nestedUpdates refuse: refuses a listed child carrying fields', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert({ id: 2, name: 'row' });

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.createMany(
				[{ id: 1, children: [{ id: 2, name: 'nested' }] }],
				{ nestedUpdates: 'refuse' },
			))
			.rejects
			.toThrow(new InvalidPayloadError({
				reason: 'Record 2 of "entries" is nested with fields besides its key,'
					+ ' refused by nestedUpdates=refuse',
			}));

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 2, name: 'row', parent: null },
		]);
	});

	it('nestedUpdates skip: only links a listed child carrying fields', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert({ id: 2, name: 'row' });

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.createMany(
				[{ id: 1, children: [{ id: 2, name: 'nested' }] }],
				{ nestedUpdates: 'skip' },
			))
			.resolves.toStrictEqual([1]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
			{ id: 2, name: 'row', parent: 1 },
		]);
	});

	it('nestedUpdates refuse: refuses a one-to-many update alteration', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert([{ id: 1 }, { id: 2, name: 'row' }]);

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.updateOne(
				1,
				{ children: { update: [{ id: 2, name: 'nested' }] } },
				{ nestedUpdates: 'refuse' },
			))
			.rejects
			.toThrow(new InvalidPayloadError({
				reason: 'Record 2 of "entries" is nested with fields besides its key,'
					+ ' refused by nestedUpdates=refuse',
			}));

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
			{ id: 2, name: 'row', parent: null },
		]);
	});

	it('nestedUpdates refuse: lets an update of no row through', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert([{ id: 1 }]);

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.updateOne(
				1,
				{ children: { update: [{ id: 99, name: 'nested' }] } },
				{ nestedUpdates: 'refuse' },
			))
			.resolves.toStrictEqual(1);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
		]);
	});

	it('nestedUpdates refuse: links a listed child naming its parent', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert([{ id: 1 }, { id: 2, name: 'row' }]);

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.updateOne(
				1,
				{ children: [{ id: 2, parent: 1 }] },
				{ nestedUpdates: 'refuse' },
			))
			.resolves.toStrictEqual(1);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
			{ id: 2, name: 'row', parent: 1 },
		]);
	});

	it('nestedUpdates refuse: links an altered child naming its parent', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert([{ id: 1 }, { id: 2, name: 'row' }]);

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.updateOne(
				1,
				{ children: { update: [{ id: 2, parent: 1 }] } },
				{ nestedUpdates: 'refuse' },
			))
			.resolves.toStrictEqual(1);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
			{ id: 2, name: 'row', parent: 1 },
		]);
	});

	it('nestedUpdates skip: only links an update alteration child', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert([{ id: 1 }, { id: 2, name: 'row' }]);

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.updateOne(
				1,
				{ children: { update: [{ id: 2, name: 'nested' }] } },
				{ nestedUpdates: 'skip' },
			))
			.resolves.toStrictEqual(1);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
			{ id: 2, name: 'row', parent: 1 },
		]);
	});

	it('nestedUpdates skip: leaves an altered child already linked', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert([
			{ id: 1 },
			{ id: 2, name: 'row', parent: 1 },
		]);

		emitter.onFilter('entries.items.update', recordUpdateFilter);

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('name').string();
						c.field('parent').m2o('entries');
						c.field('children').o2m('entries', 'parent');
					})
					.build(),
			})
				.updateOne(
					1,
					{ children: { update: [{ id: 2, name: 'nested' }] } },
					{ nestedUpdates: 'skip' },
				))
				.resolves.toStrictEqual(1);
		}
		finally {
			emitter.offFilter('entries.items.update', recordUpdateFilter);
		}

		expect(hookCalls).toStrictEqual([
			['update filter', [{
				data: { children: { update: [{ id: 2, name: 'nested' }] } },
				keys: [1],
			}]],
		]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
			{ id: 2, name: 'row', parent: 1 },
		]);
	});

	it('nestedUpdates apply: leaves a linked child of a key alone', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert([
			{ id: 1 },
			{ id: 2, name: 'row', parent: 1 },
		]);

		emitter.onFilter('entries.items.update', recordUpdateFilter);

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('name').string();
						c.field('parent').m2o('entries');
						c.field('children').o2m('entries', 'parent');
					})
					.build(),
			})
				.updateOne(1, { children: { update: [{ id: 2 }] } }))
				.resolves.toStrictEqual(1);
		}
		finally {
			emitter.offFilter('entries.items.update', recordUpdateFilter);
		}

		expect(hookCalls).toStrictEqual([
			['update filter', [{
				data: { children: { update: [{ id: 2 }] } },
				keys: [1],
			}]],
		]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
			{ id: 2, name: 'row', parent: 1 },
		]);
	});

	it.each([
		{ children: { update: [{ id: 2, parent: 1 }] } },
		{ children: [{ id: 2, parent: 1 }] },
	])('nestedUpdates apply: leaves a linked child naming its parent: %o', async (
		payload,
	) => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert([
			{ id: 1 },
			{ id: 2, name: 'row', parent: 1 },
		]);

		emitter.onFilter('entries.items.update', recordUpdateFilter);

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('name').string();
						c.field('parent').m2o('entries');
						c.field('children').o2m('entries', 'parent');
					})
					.build(),
			})
				.updateOne(1, payload))
				.resolves.toStrictEqual(1);
		}
		finally {
			emitter.offFilter('entries.items.update', recordUpdateFilter);
		}

		expect(hookCalls).toStrictEqual([
			['update filter', [{ data: payload, keys: [1] }]],
		]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
			{ id: 2, name: 'row', parent: 1 },
		]);
	});

	it.each([
		{ children: ['00000000-0000-4000-8000-00000000000b'] },
		{
			children: [{
				id: '00000000-0000-4000-8000-00000000000b',
				parent: '00000000-0000-4000-8000-00000000000a',
			}],
		},
	])(oneLine`
		nestedUpdates refuse: leaves a child linked to a uuid parent the route
		names in capitals: %o
	`, async (payload) => {
		await database.schema.createTable('entries', (table) => {
			table.string('id').primary();
			table.string('parent');
		});

		await database('entries').insert([
			{ id: '00000000-0000-4000-8000-00000000000a' },
			{
				id: '00000000-0000-4000-8000-00000000000b',
				parent: '00000000-0000-4000-8000-00000000000a',
			},
		]);

		emitter.onFilter('entries.items.update', recordUpdateFilter);

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id')
							.uuid()
							.primary();

						c.field('parent').m2o('entries');
						c.field('children').o2m('entries', 'parent');
					})
					.build(),
			})
				.updateOne(
					'00000000-0000-4000-8000-00000000000A',
					payload,
					{ nestedUpdates: 'refuse' },
				))
				.resolves.toStrictEqual('00000000-0000-4000-8000-00000000000A');
		}
		finally {
			emitter.offFilter('entries.items.update', recordUpdateFilter);
		}

		expect(hookCalls).toStrictEqual([
			['update filter', [{
				data: payload,
				keys: ['00000000-0000-4000-8000-00000000000A'],
			}]],
		]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: '00000000-0000-4000-8000-00000000000a', parent: null },
			{
				id: '00000000-0000-4000-8000-00000000000b',
				parent: '00000000-0000-4000-8000-00000000000a',
			},
		]);
	});

	it(oneLine`
		writes a row a child of an earlier row carries the key of before that
		earlier row under disableBatching
	`, async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.createMany([
				{ id: 1, children: [{ id: 2 }] },
				{ id: 2, name: 'x' },
			], { mutationBatching: 'disableBatching' }))
			.resolves.toStrictEqual([1, 2]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, name: null, parent: null },
			{ id: 2, name: 'x', parent: 1 },
		]);
	});

	it(oneLine`
		writes a row a child of an earlier row names before that earlier row
		under disableBatching
	`, async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');

			table.integer('sibling')
				.references('id')
				.inTable('entries');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('parent').m2o('entries');
					c.field('sibling').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.createMany([
				{ id: 1, children: [{ id: 9, sibling: 2 }] },
				{ id: 2 },
			], { mutationBatching: 'disableBatching' }))
			.resolves.toStrictEqual([1, 2]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: null, sibling: null },
			{ id: 2, parent: null, sibling: null },
			{ id: 9, parent: 1, sibling: 2 },
		]);
	});

	it(oneLine`
		writes a batch in payload order whatever its rows' O2M children name
	`, async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		emitter.onFilter('entries.items.create', recordCreateFilter);

		try {
			await expect(new ItemsService('entries', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('entries', (c) => {
						c.field('id').id();
						c.field('parent').m2o('entries');
						c.field('children').o2m('entries', 'parent');
					})
					.build(),
			})
				.createMany([
					{ id: 1, children: [2] },
					{ id: 2 },
				]))
				.resolves.toStrictEqual([1, 2]);
		}
		finally {
			emitter.offFilter('entries.items.create', recordCreateFilter);
		}

		expect(hookCalls).toStrictEqual([
			['create filter', [
				{ data: { id: 1, children: [2] } },
				{ data: { id: 2 } },
			]],
		]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: null },
			{ id: 2, parent: 1 },
		]);
	});

	it(oneLine`
		writes a row its M2O names before a row whose O2M child names it under
		disableBatching
	`, async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();

			table.integer('parent')
				.references('id')
				.inTable('entries');

			table.integer('sibling');
		});

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('parent').m2o('entries');
					c.field('sibling').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.createMany([
				{ id: 2, parent: 1 },
				{ id: 1, children: [{ id: 9, sibling: 2 }] },
			], { mutationBatching: 'disableBatching' }))
			.resolves.toStrictEqual([2, 1]);

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 1, parent: null, sibling: null },
			{ id: 2, parent: 1, sibling: null },
			{ id: 9, parent: 1, sibling: 2 },
		]);
	});

	it('nestedUpdates apply: leaves a child of a uuid in capitals', async () => {
		await database.schema.createTable('pages', (table) => {
			table.string('id').primary();
		});

		await database.schema.createTable('blocks', (table) => {
			table.integer('id').primary();
			table.string('page');
		});

		// the uuid stored in lowercase, as Postgres returns it
		await database('pages').insert({ id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' });

		await database('blocks').insert({
			id: 2,
			page: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
		});

		emitter.onFilter('pages.items.update', recordUpdateFilter);
		emitter.onFilter('blocks.items.update', recordUpdateFilter);

		try {
			await expect(new ItemsService('pages', {
				knex: database,
				schema: new SchemaBuilder()
					.collection('pages', (c) => {
						c.field('id').uuid()
							.primary();

						c.field('blocks').o2m('blocks', 'page');
					})
					.collection('blocks', (c) => {
						c.field('id').id();
						c.field('page').m2o('pages');
					})
					.build(),
			})
				.updateOne(
					'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11',
					{ blocks: { update: [{ id: 2 }] } },
				))
				.resolves.toStrictEqual('A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11');
		}
		finally {
			emitter.offFilter('pages.items.update', recordUpdateFilter);
			emitter.offFilter('blocks.items.update', recordUpdateFilter);
		}

		expect(hookCalls).toStrictEqual([
			['update filter', [{
				data: { blocks: { update: [{ id: 2 }] } },
				keys: ['A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11'],
			}]],
		]);

		await expect(database('blocks')).resolves.toStrictEqual([
			{ id: 2, page: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' },
		]);
	});

	it('nestedUpdates refuse: takes a child naming a uuid in capitals', async () => {
		await database.schema.createTable('pages', (table) => {
			table.string('id').primary();
		});

		await database.schema.createTable('blocks', (table) => {
			table.integer('id').primary();
			table.string('page');
		});

		// the uuid stored in lowercase, as Postgres returns it
		await database('pages').insert({ id: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' });

		await database('blocks').insert({
			id: 2,
			page: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
		});

		await expect(new ItemsService('pages', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('pages', (c) => {
					c.field('id').uuid()
						.primary();

					c.field('blocks').o2m('blocks', 'page');
				})
				.collection('blocks', (c) => {
					c.field('id').id();
					c.field('page').m2o('pages');
				})
				.build(),
		})
			.updateOne(
				'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11',
				{
					blocks: {
						update: [{ id: 2, page: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' }],
					},
				},
				{ nestedUpdates: 'refuse' },
			))
			.resolves.toStrictEqual('A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11');

		await expect(database('blocks')).resolves.toStrictEqual([
			{ id: 2, page: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11' },
		]);
	});

	it('nestedUpdates refuse: refuses a nested any-to-one record', async () => {
		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('collection');
			table.string('item');
		});

		await database.schema.createTable('pages', (table) => {
			table.integer('id').primary();
			table.string('title');
		});

		await database('pages').insert({ id: 2, title: 'row' });

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('collection').string();
					c.field('item').a2o(['pages']);
				})
				.collection('pages', (c) => {
					c.field('id').id();
					c.field('title').string();
				})
				.build(),
		})
			.createMany(
				[{ id: 1, collection: 'pages', item: { id: 2, title: 'nested' } }],
				{ nestedUpdates: 'refuse' },
			))
			.rejects
			.toThrow(new InvalidPayloadError({
				reason: 'Record 2 of "pages" is nested with fields besides its key,'
					+ ' refused by nestedUpdates=refuse',
			}));

		await expect(database('entries')).resolves.toStrictEqual([]);

		await expect(database('pages')).resolves.toStrictEqual([
			{ id: 2, title: 'row' },
		]);
	});

	it('nestedUpdates skip: names the row of a nested any-to-one record', async () => {
		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('collection');
			table.string('item');
		});

		await database.schema.createTable('pages', (table) => {
			table.integer('id').primary();
			table.string('title');
		});

		await database('pages').insert({ id: 2, title: 'row' });

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('collection').string();
					c.field('item').a2o(['pages']);
				})
				.collection('pages', (c) => {
					c.field('id').id();
					c.field('title').string();
				})
				.build(),
		})
			.createMany(
				[{ id: 1, collection: 'pages', item: { id: 2, title: 'nested' } }],
				{ nestedUpdates: 'skip' },
			))
			.resolves.toStrictEqual([1]);

		await expect(database('entries')).resolves.toStrictEqual([
			{ id: 1, collection: 'pages', item: '2' },
		]);

		await expect(database('pages')).resolves.toStrictEqual([
			{ id: 2, title: 'row' },
		]);
	});

	it('nestedUpdates refuse: refuses a listed child two levels deep', async () => {
		await database.raw('PRAGMA foreign_keys = ON');

		await database.schema.createTable('entries', (table) => {
			table.integer('id').primary();
			table.string('name');

			table.integer('parent')
				.references('id')
				.inTable('entries');
		});

		await database('entries').insert({ id: 2, name: 'row' });

		await expect(new ItemsService('entries', {
			knex: database,
			schema: new SchemaBuilder()
				.collection('entries', (c) => {
					c.field('id').id();
					c.field('name').string();
					c.field('parent').m2o('entries');
					c.field('children').o2m('entries', 'parent');
				})
				.build(),
		})
			.createMany(
				[{
					id: 1,
					children: [{ id: 3, children: [{ id: 2, name: 'nested' }] }],
				}],
				{ nestedUpdates: 'refuse' },
			))
			.rejects
			.toThrow(new InvalidPayloadError({
				reason: 'Record 2 of "entries" is nested with fields besides its key,'
					+ ' refused by nestedUpdates=refuse',
			}));

		await expect(database('entries').orderBy('id')).resolves.toStrictEqual([
			{ id: 2, name: 'row', parent: null },
		]);
	});

	it('disableBatching creates one row at a time', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.createMany([
			{ id: 3, name: 'three' },
			{ id: 4, name: 'four' },
		], { mutationBatching: 'disableBatching' }))
			.resolves.toStrictEqual([3, 4]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'insert into `test` (`id`, `name`) values (?, ?) returning `id`',
			'insert into `test` (`id`, `name`) values (?, ?) returning `id`',
			'COMMIT;',
		]);

		expect(hookCalls).toStrictEqual([
			['create filter', [{ data: { id: 3, name: 'three' } }]],
			['create filter', [{ data: { id: 4, name: 'four' } }]],
			['create action', [3]],
			['create action', [4]],
		]);
	});

	it('disableBatching fires no create action for a rolled-back row', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.createMany([
			{ id: 3, name: 'three' },
			{ id: 4, name: 'one' },
		], { mutationBatching: 'disableBatching' }))
			.rejects.toStrictEqual(new RecordNotUniqueError({
				collection: 'test',
				field: 'name',
				value: 'one',
			}));

		expect(hookCalls).toStrictEqual([
			['create filter', [{ data: { id: 3, name: 'three' } }]],
			['create filter', [{ data: { id: 4, name: 'one' } }]],
		]);
	});

	it('disableBatching fires no action of a rolled-back group', async () => {
		await expect(new ItemsService('test', { knex: database, schema }).updateBatch([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'uno' },
		], { mutationBatching: 'disableBatching' }))
			.rejects.toStrictEqual(new RecordNotUniqueError({
				collection: 'test',
				field: 'name',
				value: 'uno',
			}));

		expect(hookCalls).toStrictEqual([
			['update filter', [{ data: { name: 'uno' }, keys: [1] }]],
			['update filter', [{ data: { name: 'uno' }, keys: [2] }]],
		]);
	});

	it('disableBatching fires no action of a rolled-back payload', async () => {
		await expect(new ItemsService('test', { knex: database, schema }).upsertMany([
			{ id: 10, name: 'ten' },
			{ id: 11, name: 'one' },
		], { mutationBatching: 'disableBatching' }))
			.rejects.toStrictEqual(new RecordNotUniqueError({
				collection: 'test',
				field: 'name',
				value: 'one',
			}));

		expect(hookCalls).toStrictEqual([
			['create filter', [{ data: { id: 10, name: 'ten' } }]],
			['create filter', [{ data: { id: 11, name: 'one' } }]],
		]);
	});

	it.each(['preserveMutationOrder', 'minimizeMutations'] as const)(
		'%s fires no action of a rolled-back payload',
		async (mutationBatching) => {
			await expect(new ItemsService('test', { knex: database, schema }).upsertMany([
				{ id: 1, name: 'uno' },
				{ id: 3, name: 'two' },
			], { mutationBatching }))
				.rejects.toStrictEqual(new RecordNotUniqueError({
					collection: 'test',
					field: 'name',
					value: 'two',
				}));

			await expect(database('test').orderBy('id')).resolves.toStrictEqual([
				{ id: 1, name: 'one' },
				{ id: 2, name: 'two' },
			]);

			expect(hookCalls).toStrictEqual([
				['update filter', [{ data: { name: 'uno' }, keys: [1] }]],
				['create filter', [{ data: { id: 3, name: 'two' } }]],
			]);
		},
	);

	it.each(['preserveMutationOrder', 'minimizeMutations'] as const)(
		'%s fires no action of a run that a later run rolled back',
		async (mutationBatching) => {
			await expect(new ItemsService('test', { knex: database, schema }).upsertMany([
				{ id: 1, name: 'uno' },
				{ id: 1, name: 'two' },
			], { mutationBatching }))
				.rejects.toStrictEqual(new RecordNotUniqueError({
					collection: 'test',
					field: 'name',
					value: 'two',
				}));

			expect(hookCalls).toStrictEqual([
				['update filter', [{ data: { name: 'uno' }, keys: [1] }]],
				['update filter', [{ data: { name: 'two' }, keys: [1] }]],
			]);
		},
	);

	it('upsertMany hands its actions to the bypass of the caller', async () => {
		const heldEvents: unknown[] = [];

		await new ItemsService('test', { knex: database, schema }).upsertMany(
			[{ id: 1, name: 'uno' }],
			{
				bypassEmitAction: ({ event }) => {
					heldEvents.push(event);
				},
			},
		);

		expect(heldEvents).toStrictEqual([['items.update', 'test.items.update']]);

		expect(hookCalls).toStrictEqual([
			['update filter', [{ data: { name: 'uno' }, keys: [1] }]],
		]);
	});

	it('upsertMany fires the actions of the attempt that committed', async () => {
		const busyOnSecondRow = vi.fn()
			.mockImplementationOnce((payload) => payload)
			.mockImplementationOnce(() => {
				throw Object.assign(new Error('database is locked'), {
					code: 'SQLITE_BUSY',
				});
			})
			.mockImplementation((payload) => payload);

		emitter.onFilter('test.items.create', busyOnSecondRow);

		try {
			await expect(new ItemsService('test', { knex: database, schema }).upsertMany([
				{ id: 3, name: 'three' },
				{ id: 1, name: 'uno' },
				{ id: 4, name: 'four' },
			]))
				.resolves.toStrictEqual([3, 1, 4]);
		}
		finally {
			emitter.offFilter('test.items.create', busyOnSecondRow);
		}

		expect(hookCalls).toStrictEqual([
			['create filter', [{ data: { id: 3, name: 'three' } }]],
			['update filter', [{ data: { name: 'uno' }, keys: [1] }]],
			['create filter', [{ data: { id: 4, name: 'four' } }]],
			['create filter', [{ data: { id: 3, name: 'three' } }]],
			['update filter', [{ data: { name: 'uno' }, keys: [1] }]],
			['create filter', [{ data: { id: 4, name: 'four' } }]],
			['create action', [3]],
			['update action', [{ data: { name: 'uno' }, keys: [1] }]],
			['create action', [4]],
		]);
	});

	it('disableBatching fires the actions of the attempt that committed', async () => {
		const busyOnSecondRow = vi.fn()
			.mockImplementationOnce((payload) => payload)
			.mockImplementationOnce(() => {
				throw Object.assign(new Error('database is locked'), {
					code: 'SQLITE_BUSY',
				});
			})
			.mockImplementation((payload) => payload);

		emitter.onFilter('test.items.create', busyOnSecondRow);

		try {
			await expect(new ItemsService('test', { knex: database, schema }).createMany([
				{ id: 3, name: 'three' },
				{ id: 4, name: 'four' },
			], { mutationBatching: 'disableBatching' }))
				.resolves.toStrictEqual([3, 4]);
		}
		finally {
			emitter.offFilter('test.items.create', busyOnSecondRow);
		}

		expect(hookCalls).toStrictEqual([
			['create filter', [{ data: { id: 3, name: 'three' } }]],
			['create filter', [{ data: { id: 4, name: 'four' } }]],
			['create filter', [{ data: { id: 3, name: 'three' } }]],
			['create filter', [{ data: { id: 4, name: 'four' } }]],
			['create action', [3]],
			['create action', [4]],
		]);
	});

	it('disableBatching refuses an oversized createMany before any hook', async () => {
		env['MAX_BATCH_MUTATION'] = 2;

		try {
			await expect(new ItemsService('test', { knex: database, schema }).createMany([
				{ id: 3, name: 'three' },
				{ id: 4, name: 'four' },
				{ id: 5, name: 'five' },
			], { mutationBatching: 'disableBatching' }))
				.rejects.toStrictEqual(new InvalidPayloadError({
					reason: 'Exceeded max batch mutation limit of 2',
				}));

			expect(hookCalls).toStrictEqual([]);
		}
		finally {
			env['MAX_BATCH_MUTATION'] = 100000;
		}
	});

	it('disableBatching refuses an oversized upsertMany before any hook', async () => {
		env['MAX_BATCH_MUTATION'] = 2;

		try {
			await expect(new ItemsService('test', { knex: database, schema }).upsertMany([
				{ id: 3, name: 'three' },
				{ id: 4, name: 'four' },
				{ id: 5, name: 'five' },
			], { mutationBatching: 'disableBatching' }))
				.rejects.toStrictEqual(new InvalidPayloadError({
					reason: 'Exceeded max batch mutation limit of 2',
				}));

			expect(hookCalls).toStrictEqual([]);
		}
		finally {
			env['MAX_BATCH_MUTATION'] = 100000;
		}
	});

	it('disableBatching runs a subclass createMany once', async () => {
		const overrideCalls: unknown[] = [];

		class RecordingService extends ItemsService {
			constructor(options: AbstractServiceOptions) {
				super('test', options);
			}

			override async createMany(
				data: Partial<Item>[],
				opts?: MutationOptions,
			): Promise<PrimaryKey[]> {
				overrideCalls.push(data);

				return await super.createMany(data, opts);
			}
		}

		await expect(new RecordingService({ knex: database, schema })
			.createMany([
				{ id: 3, name: 'three' },
				{ id: 4, name: 'four' },
			], { mutationBatching: 'disableBatching' }))
			.resolves.toStrictEqual([3, 4]);

		expect(overrideCalls).toStrictEqual([
			[{ id: 3, name: 'three' }, { id: 4, name: 'four' }],
		]);
	});

	it('disableBatching runs a subclass updateGroups once', async () => {
		const overrideCalls: unknown[] = [];

		class RecordingService extends ItemsService {
			constructor(options: AbstractServiceOptions) {
				super('test', options);
			}

			override async updateGroups(
				groups: UpdateGroup<Item>[],
				opts?: MutationOptions,
			): Promise<PrimaryKey[]> {
				overrideCalls.push(groups);

				return await super.updateGroups(groups, opts);
			}
		}

		await expect(new RecordingService({ knex: database, schema })
			.updateBatch([
				{ id: 1, name: 'uno' },
				{ id: 2, name: 'dos' },
			], { mutationBatching: 'disableBatching' }))
			.resolves.toStrictEqual([1, 2]);

		expect(overrideCalls).toStrictEqual([[
			{ data: { name: 'uno' }, keys: [1] },
			{ data: { name: 'dos' }, keys: [2] },
		]]);
	});

	it('disableBatching checks the user count once per createMany', async () => {
		vi.mocked(validateUserCountIntegrity).mockClear();

		await new ItemsService('test', { knex: database, schema }).createMany([
			{ id: 3, name: 'three' },
			{ id: 4, name: 'four' },
		], {
			mutationBatching: 'disableBatching',
			userIntegrityCheckFlags: UserIntegrityCheckFlag.All,
		});

		expect(validateUserCountIntegrity).toHaveBeenCalledTimes(1);
	});

	it('disableBatching checks the user count once per updateBatch', async () => {
		vi.mocked(validateUserCountIntegrity).mockClear();

		await new ItemsService('test', { knex: database, schema }).updateBatch([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'dos' },
		], {
			mutationBatching: 'disableBatching',
			userIntegrityCheckFlags: UserIntegrityCheckFlag.All,
		});

		expect(validateUserCountIntegrity).toHaveBeenCalledTimes(1);
	});

	it('disableBatching defers the user check on createMany', async () => {
		vi.mocked(validateUserCountIntegrity).mockClear();

		const onRequireUserIntegrityCheck = vi.fn();

		await new ItemsService('test', { knex: database, schema }).createMany([
			{ id: 3, name: 'three' },
			{ id: 4, name: 'four' },
		], {
			mutationBatching: 'disableBatching',
			userIntegrityCheckFlags: UserIntegrityCheckFlag.All,
			onRequireUserIntegrityCheck,
		});

		expect(onRequireUserIntegrityCheck).toHaveBeenCalledTimes(1);

		expect(onRequireUserIntegrityCheck).toHaveBeenCalledWith(
			UserIntegrityCheckFlag.All,
		);

		expect(validateUserCountIntegrity).not.toHaveBeenCalled();
	});

	it('disableBatching defers the user check on updateBatch', async () => {
		vi.mocked(validateUserCountIntegrity).mockClear();

		const onRequireUserIntegrityCheck = vi.fn();

		await new ItemsService('test', { knex: database, schema }).updateBatch([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'dos' },
		], {
			mutationBatching: 'disableBatching',
			userIntegrityCheckFlags: UserIntegrityCheckFlag.All,
			onRequireUserIntegrityCheck,
		});

		expect(onRequireUserIntegrityCheck).toHaveBeenCalledTimes(1);

		expect(onRequireUserIntegrityCheck).toHaveBeenCalledWith(
			UserIntegrityCheckFlag.All,
		);

		expect(validateUserCountIntegrity).not.toHaveBeenCalled();
	});

	it('disableBatching updates one group at a time', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.updateBatch([
			{ id: 1, name: 'uno' },
			{ id: 2, name: 'dos' },
		], { mutationBatching: 'disableBatching' }))
			.resolves.toStrictEqual([1, 2]);

		expect(sqlStatements).toStrictEqual([
			'BEGIN;',
			'update `test` set `name` = ? where `id` in (?)',
			'update `test` set `name` = ? where `id` in (?)',
			'COMMIT;',
		]);

		expect(hookCalls).toStrictEqual([
			['update filter', [{ data: { name: 'uno' }, keys: [1] }]],
			['update filter', [{ data: { name: 'dos' }, keys: [2] }]],
			['update action', [{ data: { name: 'uno' }, keys: [1] }]],
			['update action', [{ data: { name: 'dos' }, keys: [2] }]],
		]);
	});

	it('no refuseChildJoiningSeveralRows under disableBatching: create', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.createMany([{ id: 3, name: 'three' }], {
			mutationBatching: 'disableBatching',
			refuseChildJoiningSeveralRows: true,
		})).rejects.toStrictEqual(new Error(
			'"refuseChildJoiningSeveralRows" cannot run under disableBatching '
			+ '(from "mutationBatching")',
		));

		expect(sqlStatements).toStrictEqual([]);
		expect(hookCalls).toStrictEqual([]);
	});

	it('no refuseChildJoiningSeveralRows under disableBatching: update', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.updateBatch([{ id: 1, name: 'uno' }], {
			mutationBatching: 'disableBatching',
			refuseChildJoiningSeveralRows: true,
		})).rejects.toStrictEqual(new Error(
			'"refuseChildJoiningSeveralRows" cannot run under disableBatching '
			+ '(from "mutationBatching")',
		));

		expect(sqlStatements).toStrictEqual([]);
		expect(hookCalls).toStrictEqual([]);
	});

	it('no refuseChildJoiningSeveralRows under disableBatching: upsert', async () => {
		const service = new ItemsService('test', { knex: database, schema });

		await expect(service.upsertMany([
			{ id: 1, name: 'uno' },
			{ id: 3, name: 'three' },
		], {
			mutationBatching: 'disableBatching',
			refuseChildJoiningSeveralRows: true,
		})).rejects.toStrictEqual(new Error(
			'"refuseChildJoiningSeveralRows" cannot run under disableBatching '
			+ '(from "mutationBatching")',
		));

		expect(sqlStatements).toStrictEqual([]);
		expect(hookCalls).toStrictEqual([]);
	});
});

describe('Services / Items / querySyntaxVersion', () => {
	const schema = new SchemaBuilder()
		.collection('articles', (c) => {
			c.field('id').id();
			c.field('title').string();
			c.field('publish_at').timestamp();
		})
		.collection('labels', (c) => {
			c.field('code').string()
				.primary();

			c.field('name').string();
		})
		.collection('directus_versions', (c) => {
			c.field('id').uuid()
				.primary();

			c.field('key').string();
			c.field('collection').string();
			c.field('item').string();
			c.field('delta').json();
		})
		.collection('banner', (c) => {
			c.field('id').id();
			c.field('caption').string();
		})
		.collection('directus_files', (c) => {
			c.field('id').uuid()
				.primary();

			c.field('title').string();
		})
		.build();

	schema.collections['banner']!.singleton = true;

	let db: Knex;
	let tracker: Tracker;

	beforeAll(() => {
		db = knex.default({ client: MockClient });
		tracker = createTracker(db);
	});

	beforeEach(() => {
		vi.useFakeTimers({
			now: new Date('2027-01-01T00:00:00.000Z'),
			toFake: ['Date'],
		});

		tracker.on.select('articles').response([{ id: 1 }]);
		tracker.on.select('labels').response([{ code: 'true' }]);
		tracker.on.select('banner').response([{ id: 1, caption: 'true' }]);
		tracker.on.delete('articles').response(1);
		tracker.on.update('articles').response(1);
	});

	afterEach(() => {
		vi.useRealTimers();
		tracker.reset();
		vi.restoreAllMocks();
	});

	describe('which version a read takes its query in', () => {
		it('syntax 1 with no version named', async () => {
			await new ItemsService('articles', { knex: db, schema })
				.readByQuery({ filter: { title: { _eq: 'true' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual(['true']);
		});

		it('syntax 2 from the constructor option', async () => {
			await new ItemsService('articles', { knex: db, schema, querySyntaxVersion: 2 })
				.readByQuery({ filter: { title: { _eq: 'true' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual([true]);
		});

		it('the setter over the constructor option', async () => {
			const service = new ItemsService('articles', {
				knex: db,
				schema,
				querySyntaxVersion: 2,
			});

			service.querySyntaxVersion = 1;

			await service.readByQuery({ filter: { title: { _eq: 'true' } } });

			expect(service.querySyntaxVersion).toBe(1);
			expect(tracker.history.select[0]!.bindings).toStrictEqual(['true']);
		});

		it('the call\'s option over the setter', async () => {
			const service = new ItemsService('articles', { knex: db, schema });

			service.querySyntaxVersion = 2;

			await service.readByQuery(
				{ filter: { title: { _eq: 'true' } } },
				{ querySyntaxVersion: 1 },
			);

			expect(tracker.history.select[0]!.bindings).toStrictEqual(['true']);
		});

		it('the call\'s option over the constructor option', async () => {
			await new ItemsService('articles', { knex: db, schema, querySyntaxVersion: 1 })
				.readByQuery(
					{ filter: { title: { _eq: 'true' } } },
					{ querySyntaxVersion: 2 },
				);

			expect(tracker.history.select[0]!.bindings).toStrictEqual([true]);
		});

		it('a syntax 2 read resolves $NOW as REST does', async () => {
			await new ItemsService('articles', { knex: db, schema, querySyntaxVersion: 2 })
				.readByQuery({
					fields: ['id'],
					filter: { publish_at: { _lt: '$NOW' } },
				});

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				'2027-01-01T00:00:00.000Z',
			]);
		});

		it(oneLine`
			readOne reads "null" as null, a key "true" as the string, under
			syntax 2
		`, async () => {
			await new ItemsService('labels', { knex: db, schema, querySyntaxVersion: 2 })
				.readOne('true', { filter: { name: { _neq: 'null' } } });

			expect(tracker.history.select[0]!.bindings)
				.toStrictEqual(['true']);
		});

		it(oneLine`
			readMany reads "null" as null, a key "true" as the string, under
			syntax 2
		`, async () => {
			await new ItemsService('labels', { knex: db, schema, querySyntaxVersion: 2 })
				.readMany(['true'], { filter: { name: { _neq: 'null' } } });

			expect(tracker.history.select[0]!.bindings)
				.toStrictEqual(['true', 1]);
		});

		it('readSingleton reads "true" as true under syntax 2', async () => {
			await new ItemsService('banner', { knex: db, schema, querySyntaxVersion: 2 })
				.readSingleton({ filter: { caption: { _eq: 'true' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual([true, 1]);
		});

		it('readSingleton reads a syntax 2 groupBy once', async () => {
			await expect(new ItemsService('banner', {
				knex: db,
				schema,
				querySyntaxVersion: 2,
			}).readSingleton({ groupBy: ['caption'] }))
				.resolves
				.toStrictEqual({ caption: 'true' });

			expect(tracker.history.select[0]!.bindings).toStrictEqual([1]);
		});

		it('readOne reads a call\'s syntax 2 "true" once', async () => {
			await new ItemsService('labels', { knex: db, schema })
				.readOne(
					'true',
					{ filter: { name: { _eq: 'true' } } },
					{ querySyntaxVersion: 2 },
				);

			expect(tracker.history.select[0]!.bindings)
				.toStrictEqual([true, 'true']);
		});

		it('readMany reads a call\'s syntax 2 "true" once', async () => {
			await new ItemsService('labels', { knex: db, schema })
				.readMany(
					['true'],
					{ filter: { name: { _eq: 'true' } } },
					{ querySyntaxVersion: 2 },
				);

			expect(tracker.history.select[0]!.bindings)
				.toStrictEqual(['true', true, 1]);
		});

		describe('readMany under syntax 2, QUERY_LIMIT_MAX set', () => {
			beforeEach(() => {
				env['QUERY_LIMIT_DEFAULT'] = 1;
				env['QUERY_LIMIT_MAX'] = 10;
			});

			afterEach(() => {
				delete env['QUERY_LIMIT_DEFAULT'];
				delete env['QUERY_LIMIT_MAX'];
			});

			it('reads every key asked, with no limit written', async () => {
				await new ItemsService('labels', { knex: db, schema, querySyntaxVersion: 2 })
					.readMany(['first', 'second'], { fields: ['code'] });

				expect(tracker.history.select[0]!.bindings)
					.toStrictEqual(['first', 'second', 2]);
			});

			it('caps the keys by the limit the caller wrote', async () => {
				await new ItemsService('labels', { knex: db, schema, querySyntaxVersion: 2 })
					.readMany(['first', 'second'], { fields: ['code'], limit: 1 });

				expect(tracker.history.select[0]!.bindings)
					.toStrictEqual(['first', 'second', 1]);
			});
		});
	});

	describe('an unknown version is refused, named', () => {
		it('from the constructor option', () => {
			expect(() => {
				return new ItemsService('articles', {
					knex: db,
					schema,
					querySyntaxVersion: 3 as never,
				});
			}).toThrow(new Error('No query syntax version 3: a service reads 1 or 2'));
		});

		it('null from the constructor option, as from the call\'s option', () => {
			expect(() => {
				return new ItemsService('articles', {
					knex: db,
					schema,
					querySyntaxVersion: null as never,
				});
			}).toThrow(new Error('No query syntax version null: a service reads 1 or 2'));
		});

		it('from the setter', () => {
			const service = new ItemsService('articles', { knex: db, schema });

			expect(() => {
				service.querySyntaxVersion = '2' as never;
			}).toThrow(new Error('No query syntax version "2": a service reads 1 or 2'));
		});

		it('from the call\'s option', async () => {
			await expect(new ItemsService('articles', { knex: db, schema })
				.readByQuery({}, { querySyntaxVersion: 3 as never }))
				.rejects
				.toThrow(new Error('No query syntax version 3: a service reads 1 or 2'));

			expect(tracker.history.select).toStrictEqual([]);
		});
	});

	it('types a read\'s query as a syntax 1 Query or an @directus/sdk one', () => {
		type SdkFieldsQuery = { fields: ['title', { author: ['name'] }] };

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ItemsService['readByQuery']>[0]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ItemsService['readOne']>[1]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ItemsService['readMany']>[1]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ItemsService['readSingleton']>[0]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ItemsService['getKeysByQuery']>[0]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ItemsService['updateByQuery']>[0]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ItemsService['deleteByQuery']>[0]>();

		expectTypeOf<Query>()
			.toExtend<Parameters<ItemsService['readByQuery']>[0]>();

		expectTypeOf<{ fields: [42] }>()
			.not.toExtend<Parameters<ItemsService['readByQuery']>[0]>();
	});

	it('types an extension\'s ItemsService read as an @directus/sdk query', () => {
		type SdkFieldsQuery = { fields: ['title', { author: ['name'] }] };
		type ExtensionItemsService = InstanceType<ExtensionsServices['ItemsService']>;

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ExtensionItemsService['readByQuery']>[0]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ExtensionItemsService['readOne']>[1]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ExtensionItemsService['readMany']>[1]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ExtensionItemsService['readSingleton']>[0]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ExtensionItemsService['getKeysByQuery']>[0]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ExtensionItemsService['updateByQuery']>[0]>();

		expectTypeOf<SdkFieldsQuery>()
			.toExtend<Parameters<ExtensionItemsService['deleteByQuery']>[0]>();

		expectTypeOf<Query>()
			.toExtend<Parameters<ExtensionItemsService['readByQuery']>[0]>();

		expectTypeOf<{ fields: [42] }>()
			.not.toExtend<Parameters<ExtensionItemsService['readByQuery']>[0]>();
	});

	describe('a write reading no query refuses a querySyntaxVersion, named', () => {
		it.each<[string, (service: ItemsService) => Promise<unknown>]>([
			[
				'createOne',
				(service: ItemsService) => {
					return service.createOne(
						{ title: 'New' },
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'createMany',
				(service: ItemsService) => {
					return service.createMany(
						[{ title: 'New' }],
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'updateOne',
				(service: ItemsService) => {
					return service.updateOne(
						1,
						{ title: 'Renamed' },
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'updateBatch',
				(service: ItemsService) => {
					return service.updateBatch(
						[{ id: 1, title: 'Renamed' }],
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'updateMany',
				(service: ItemsService) => {
					return service.updateMany(
						[1],
						{ title: 'Renamed' },
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'upsertOne',
				(service: ItemsService) => {
					return service.upsertOne(
						{ id: 1, title: 'Renamed' },
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'upsertMany',
				(service: ItemsService) => {
					return service.upsertMany(
						[{ id: 1, title: 'Renamed' }],
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'upsertSingleton',
				(service: ItemsService) => {
					return service.upsertSingleton(
						{ title: 'Renamed' },
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'deleteOne',
				(service: ItemsService) => {
					return service.deleteOne(
						1,
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'deleteMany',
				(service: ItemsService) => {
					return service.deleteMany(
						[1],
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
			[
				'updateGroups',
				(service: ItemsService) => {
					return service.updateGroups(
						[{ keys: [1], data: { title: 'Renamed' } }],
						// @ts-expect-error MutationOptions holds no querySyntaxVersion
						{ querySyntaxVersion: 2 },
					);
				},
			],
		])('%s', async (writeName, callWrite) => {
			await expect(callWrite(new ItemsService('articles', { knex: db, schema })))
				.rejects
				.toThrow(new Error(oneLine`
					${writeName} reads no query: only updateByQuery and deleteByQuery
					read a querySyntaxVersion
				`));

			expect(tracker.history.all).toStrictEqual([]);
		});
	});

	describe('a write by query reads its keys in the service\'s version', () => {
		it('deleteByQuery resolves $NOW under syntax 2', async () => {
			const deletedKeys = await new ItemsService('articles', {
				knex: db,
				schema,
				querySyntaxVersion: 2,
			}).deleteByQuery({ filter: { publish_at: { _lt: '$NOW' } } });

			expect(deletedKeys).toStrictEqual([1]);

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				'2027-01-01T00:00:00.000Z',
			]);
		});

		it('updateByQuery resolves $NOW under syntax 2', async () => {
			const updatedKeys = await new ItemsService('articles', {
				knex: db,
				schema,
				querySyntaxVersion: 2,
			}).updateByQuery(
				{ filter: { publish_at: { _lt: '$NOW' } } },
				{ title: 'Archived' },
			);

			expect(updatedKeys).toStrictEqual([1]);

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				'2027-01-01T00:00:00.000Z',
			]);
		});

		it('deleteByQuery takes the call\'s version over the service\'s', async () => {
			const deleteManySpy = vi.spyOn(ItemsService.prototype, 'deleteMany');

			await new ItemsService('articles', { knex: db, schema })
				.deleteByQuery(
					{ filter: { title: { _eq: 'true' } } },
					{ querySyntaxVersion: 2 },
				);

			expect(tracker.history.select[0]!.bindings).toStrictEqual([true]);

			expect(deleteManySpy).toHaveBeenCalledWith([1], {
				keysFromQuery: true,
				mutationTracker: expect.any(Object),
			});
		});

		it('updateByQuery takes the call\'s version over the service\'s', async () => {
			const updateManySpy = vi.spyOn(ItemsService.prototype, 'updateMany');

			await new ItemsService('articles', { knex: db, schema })
				.updateByQuery(
					{ filter: { title: { _eq: 'true' } } },
					{ title: 'Archived' },
					{ querySyntaxVersion: 2 },
				);

			expect(tracker.history.select[0]!.bindings).toStrictEqual([true]);

			expect(updateManySpy).toHaveBeenCalledWith([1], { title: 'Archived' }, {
				mutationTracker: expect.any(Object),
			});
		});

		it('getKeysByQuery takes the call\'s version over the service\'s', async () => {
			await new ItemsService('articles', { knex: db, schema, querySyntaxVersion: 2 })
				.getKeysByQuery(
					{ filter: { title: { _eq: 'true' } } },
					{ querySyntaxVersion: 1 },
				);

			expect(tracker.history.select[0]!.bindings).toStrictEqual(['true']);
		});

		it('getKeysByQuery reads a call\'s syntax 2 groupBy once', async () => {
			await expect(new ItemsService('articles', { knex: db, schema })
				.getKeysByQuery(
					{ groupBy: ['title'] },
					{ querySyntaxVersion: 2 },
				))
				.resolves
				.toStrictEqual([]);

			expect(tracker.history.select[0]!.bindings).toStrictEqual([]);
		});
	});

	describe('a syntax 1 call resolves its dynamic variables as syntax 2 does', () => {
		it.each([1, 2] as const)('$NOW on a text field, under syntax %d', async (
			querySyntaxVersion,
		) => {
			await new ItemsService('articles', { knex: db, schema, querySyntaxVersion })
				.readByQuery({ filter: { title: { _eq: '$NOW' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				new Date('2027-01-01T00:00:00.000Z'),
			]);
		});

		it.each([1, 2] as const)('a $NOW list of _between, under syntax %d', async (
			querySyntaxVersion,
		) => {
			await new ItemsService('articles', { knex: db, schema, querySyntaxVersion })
				.readByQuery({
					filter: {
						publish_at: { _between: '$NOW(-30 days),$NOW(-7 days)' },
					},
				});

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				'2026-12-02T00:00:00.000Z',
				'2026-12-25T00:00:00.000Z',
			]);
		});

		it.each([1, 2] as const)('a $NOW list of _in, under syntax %d', async (
			querySyntaxVersion,
		) => {
			await new ItemsService('articles', { knex: db, schema, querySyntaxVersion })
				.readByQuery({
					filter: { publish_at: { _in: '$NOW(-1 day),$NOW' } },
				});

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				'2026-12-31T00:00:00.000Z',
				'2027-01-01T00:00:00.000Z',
			]);
		});

		it('a $NOW list of _nbetween in a deleteByQuery\'s keys', async () => {
			await new ItemsService('articles', { knex: db, schema })
				.deleteByQuery({
					filter: {
						publish_at: { _nbetween: '$NOW(-30 days),$NOW(-7 days)' },
					},
				});

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				'2026-12-02T00:00:00.000Z',
				'2026-12-25T00:00:00.000Z',
			]);
		});

		it.each([1, 2] as const)('$CURRENT_USER, under syntax %d', async (
			querySyntaxVersion,
		) => {
			await new ItemsService('articles', {
				knex: db,
				schema,
				querySyntaxVersion,
				accountability: {
					user: 'user-1',
					role: null,
					roles: [],
					admin: true,
					app: false,
					ip: null,
				},
			}).readByQuery({ filter: { title: { _eq: '$CURRENT_USER' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual(['user-1']);
		});

		it('an unreadable $NOW adjustment as a 400, under syntax 1', async () => {
			await expect(new ItemsService('articles', { knex: db, schema })
				.readByQuery({ filter: { publish_at: { _gt: '$NOW(-1 dya)' } } }))
				.rejects
				.toThrowError(new InvalidQueryError({
					reason: '"$NOW(-1 dya)" holds no date adjustment',
				}));

			expect(tracker.history.select).toStrictEqual([]);
		});

		it('a primary key starting with $NOW as the text it is', async () => {
			await new ItemsService('labels', { knex: db, schema })
				.readOne('$NOW', { filter: { name: { _eq: '$NOW' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				new Date('2027-01-01T00:00:00.000Z'),
				'$NOW',
			]);
		});

		it('primary keys starting with $NOW as the text they are', async () => {
			await new ItemsService('labels', { knex: db, schema })
				.readMany(['$NOW'], { filter: { name: { _eq: '$NOW' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				'$NOW',
				new Date('2027-01-01T00:00:00.000Z'),
				1,
			]);
		});
	});

	describe('a dynamic variable\'s data starting with $NOW is resolved once', () => {
		// `$CURRENT_USER` resolves to the user, here the text `$NOW`.
		const accountability = {
			user: '$NOW',
			role: null,
			roles: [],
			admin: true,
			app: false,
			ip: null,
		};

		it.each([1, 2] as const)('by readByQuery, under syntax %d', async (
			querySyntaxVersion,
		) => {
			await new ItemsService('articles', {
				knex: db,
				schema,
				querySyntaxVersion,
				accountability,
			}).readByQuery({ filter: { publish_at: { _eq: '$CURRENT_USER' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual(['$NOW']);
		});

		it.each([1, 2] as const)('by readOne, under syntax %d', async (
			querySyntaxVersion,
		) => {
			await new ItemsService('articles', {
				knex: db,
				schema,
				querySyntaxVersion,
				accountability,
			}).readOne(1, { filter: { publish_at: { _eq: '$CURRENT_USER' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual(['$NOW', 1]);
		});

		it.each([1, 2] as const)('by readMany, under syntax %d', async (
			querySyntaxVersion,
		) => {
			await new ItemsService('articles', {
				knex: db,
				schema,
				querySyntaxVersion,
				accountability,
			}).readMany([1], { filter: { publish_at: { _eq: '$CURRENT_USER' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual([1, '$NOW', 1]);
		});

		it.each([1, 2] as const)('by deleteByQuery, under syntax %d', async (
			querySyntaxVersion,
		) => {
			await new ItemsService('articles', {
				knex: db,
				schema,
				querySyntaxVersion,
				accountability,
			}).deleteByQuery({ filter: { publish_at: { _eq: '$CURRENT_USER' } } });

			expect(tracker.history.select[0]!.bindings).toStrictEqual(['$NOW']);
		});

		it.each([1, 2] as const)('by FilesService.readOne, under syntax %d', async (
			querySyntaxVersion,
		) => {
			tracker.on.select('directus_files')
				.response([{ id: '7d1f4b2e-9c3a-4e5f-8a6b-1c2d3e4f5a6b' }]);

			await new FilesService({
				knex: db,
				schema,
				querySyntaxVersion,
				accountability,
			}).readOne(
				'7d1f4b2e-9c3a-4e5f-8a6b-1c2d3e4f5a6b',
				{ filter: { title: { _eq: '$CURRENT_USER' } } },
			);

			expect(tracker.history.select[0]!.bindings).toStrictEqual([
				'$NOW',
				'7d1f4b2e-9c3a-4e5f-8a6b-1c2d3e4f5a6b',
			]);
		});

		it('by a syntax 1 read of a REST query', async () => {
			const restQuery = await sanitizeQuery(
				{ filter: { publish_at: { _eq: '$CURRENT_USER' } } },
				schema,
				accountability,
			);

			await new ItemsService('articles', { knex: db, schema, accountability })
				.readByQuery(restQuery);

			expect(tracker.history.select[0]!.bindings).toStrictEqual(['$NOW']);
		});
	});

	it('a syntax 2 TFAService reads its users in syntax 1', () => {
		const service = new TFAService({ knex: db, schema, querySyntaxVersion: 2 });

		expect(service.itemsService.querySyntaxVersion).toBe(1);
	});

	it('a syntax 2 VersionsService finds the version keyed "true"', async () => {
		tracker.on.select('directus_versions').response([{ delta: { title: 'Draft' } }]);

		await expect(new VersionsService({ knex: db, schema, querySyntaxVersion: 2 })
			.getVersionSaves('true', 'articles', '1'))
			.resolves
			.toStrictEqual([{ title: 'Draft' }]);

		expect(tracker.history.select[0]!.bindings)
			.toStrictEqual(['true', 'articles', '1']);
	});
});
