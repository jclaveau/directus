import { InvalidPayloadError } from '@directus/errors';
import type { FlowRaw } from '@directus/types';
import { oneLine } from '@directus/utils';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import emitter from './emitter.js';
import { getFlowManager } from './flows.js';
import {
	readRequestScopedCachePurges,
	recordScopedCachePurged,
} from './scoped-cache/purged-record.js';
import { ActivityService } from './services/activity.js';
import { FlowsService } from './services/flows.js';
import { RevisionsService } from './services/revisions.js';
import { requestStore } from './utils/request-store.js';

vi.mock('./bus/index.js', () => {
	return { useBus: () => ({ subscribe: vi.fn(), publish: vi.fn() }) };
});

vi.mock('./database/index.js', () => ({ default: vi.fn() }));
vi.mock('./services/index.js', () => ({}));
vi.mock('./services/activity.js', () => ({ ActivityService: vi.fn() }));
vi.mock('./services/revisions.js', () => ({ RevisionsService: vi.fn() }));
vi.mock('./services/flows.js', () => ({ FlowsService: vi.fn() }));
vi.mock('./utils/get-schema.js', () => ({ getSchema: vi.fn() }));

vi.mock('./extensions/lib/scoped-cache-handle.js', () => {
	return { createScopedCacheExtensionHandle: vi.fn() };
});

const recordTrigger = vi.fn();

beforeEach(() => {
	getFlowManager().addOperation('record', (_options, { data }) => {
		recordTrigger(data['$trigger']);

		return { status: 'stamped' };
	});
});

afterEach(async () => {
	emitter.offAll();
	await (getFlowManager() as any).unload();
	vi.restoreAllMocks();
	recordTrigger.mockClear();
});

describe('event flows on item updates', () => {
	test('a filter flow runs per group, its return replacing the data', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.update'],
							collections: ['articles'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const groupsAfterFlow = await emitter.emitFilter(
			'articles.items.update',
			[
				{ data: { status: 'a' }, keys: [1, 3] },
				{ data: { status: 'b' }, keys: [2] },
			],
			{ collection: 'articles' },
		);

		expect(groupsAfterFlow).toEqual([
			{ data: { status: 'stamped' }, keys: [1, 3] },
			{ data: { status: 'stamped' }, keys: [2] },
		]);

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'articles.items.update',
				payload: { status: 'a' },
				keys: [1, 3],
				collection: 'articles',
				originalPayload: { status: 'a' },
			}],
			[{
				event: 'articles.items.update',
				payload: { status: 'b' },
				keys: [2],
				collection: 'articles',
				originalPayload: { status: 'b' },
			}],
		]);
	});

	test('a filter flow leaves a row a hook took over as it was', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.update'],
							collections: ['articles'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const groupsAfterFlow = await emitter.emitFilter(
			'articles.items.update',
			[{ key: 7 }, { data: { status: 'a' }, keys: [1] }],
			{ collection: 'articles' },
		);

		expect(groupsAfterFlow).toEqual([
			{ key: 7 },
			{ data: { status: 'stamped' }, keys: [1] },
		]);

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'articles.items.update',
				payload: { status: 'a' },
				keys: [1],
				collection: 'articles',
				originalPayload: { status: 'a' },
			}],
		]);
	});

	test('a filter flow with no return keeps each group as it was', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.update'],
							collections: ['articles'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const groupsAfterFlow = await emitter.emitFilter(
			'articles.items.update',
			[{ data: { status: 'a' }, keys: [1, 2] }],
			{ collection: 'articles' },
		);

		expect(groupsAfterFlow).toEqual([{ data: { status: 'a' }, keys: [1, 2] }]);
	});

	test('refuses a filter flow that returns null for a group', async () => {
		getFlowManager().addOperation('clear', () => null);

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.update'],
							collections: ['articles'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'clear',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const groupsAfterFlow = emitter.emitFilter(
			'articles.items.update',
			[{ data: { status: 'a' }, keys: [1, 2] }],
			{ collection: 'articles' },
		);

		await expect(groupsAfterFlow).rejects.toThrow(new InvalidPayloadError({
			reason: 'A flow on "articles.items.update" returned null for rows 1, 2;'
				+ ' an update flow returns the change to write, or nothing to keep the'
				+ ' change sent',
		}));
	});

	test('refuses a filter flow that returns a key for a group', async () => {
		getFlowManager().addOperation('answer', () => 7);

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.update'],
							collections: ['articles'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'answer',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const groupsAfterFlow = emitter.emitFilter(
			'articles.items.update',
			[{ data: { status: 'a' }, keys: [1, 2] }],
			{ collection: 'articles' },
		);

		await expect(groupsAfterFlow).rejects.toThrow(new InvalidPayloadError({
			reason: 'A flow on "articles.items.update" returned the key 7 for rows'
				+ ' 1, 2; an update flow returns the change to write, or nothing to keep'
				+ ' the change sent',
		}));
	});

	test('leaves an update an earlier filter cancelled whole cancelled', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.update'],
							collections: ['articles'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		emitter.onFilter('articles.items.update', () => null);
		await (getFlowManager() as any).load();

		const groupsAfterFlow = await emitter.emitFilter(
			'articles.items.update',
			[{ data: { status: 'a' }, keys: [1] }],
			{ collection: 'articles' },
		);

		expect(groupsAfterFlow).toBeNull();
		expect(recordTrigger).not.toHaveBeenCalled();
	});

	test('an action flow runs once per group, keys beside the data', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'action',
							scope: ['items.update'],
							collections: ['articles'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitAction('articles.items.update', {
			payload: [
				{ data: { status: 'a' }, keys: [1, 3] },
				{ data: { status: 'b' }, keys: [2] },
			],
			collection: 'articles',
		});

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'articles.items.update',
				payload: { status: 'a' },
				keys: [1, 3],
				collection: 'articles',
			}],
			[{
				event: 'articles.items.update',
				payload: { status: 'b' },
				keys: [2],
				collection: 'articles',
			}],
		]);
	});

	test('an action flow failing on one group still runs the next', async () => {
		vi.mocked(ActivityService)
			.mockImplementationOnce(function () {
				return {
					createOne: async () => {
						throw new Error('activity write failed');
					},
				} as unknown as ActivityService;
			})
			.mockImplementationOnce(function () {
				return { createOne: async () => 'activity-2' } as unknown as ActivityService;
			});

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: 'activity',
						options: {
							type: 'action',
							scope: ['items.update'],
							collections: ['articles'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitAction('articles.items.update', {
			payload: [
				{ data: { status: 'a' }, keys: [1] },
				{ data: { status: 'b' }, keys: [2] },
			],
			collection: 'articles',
		});

		expect(ActivityService).toHaveBeenCalledTimes(2);
	});

	test('a system collection listens on its grouped update event', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'action',
							scope: ['items.update'],
							collections: ['directus_users'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitAction('users.update', {
			payload: [{ data: { status: 'active' }, keys: ['u-1', 'u-2'] }],
			collection: 'directus_users',
		});

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'users.update',
				payload: { status: 'active' },
				keys: ['u-1', 'u-2'],
				collection: 'directus_users',
			}],
		]);
	});

	test('a filter flow runs on the field FieldsService emits itself', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.update'],
							collections: ['directus_fields'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const fieldAfterFlow = await emitter.emitFilter(
			'fields.update',
			{ field: 'title', meta: { note: 'x' } },
			{ keys: ['title'], collection: 'articles' },
		);

		expect(fieldAfterFlow).toEqual({ status: 'stamped' });

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'fields.update',
				payload: { field: 'title', meta: { note: 'x' } },
				keys: ['title'],
				collection: 'articles',
				originalPayload: { field: 'title', meta: { note: 'x' } },
			}],
		]);
	});

	test('an action flow runs on the field FieldsService emits itself', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'action',
							scope: ['items.update'],
							collections: ['directus_fields'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitAction('fields.update', {
			payload: { field: 'title', meta: { note: 'x' } },
			keys: ['title'],
			collection: 'articles',
		});

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'fields.update',
				payload: { field: 'title', meta: { note: 'x' } },
				keys: ['title'],
				collection: 'articles',
			}],
		]);
	});
});

describe('event flows inside the mutation transaction', () => {
	test(oneLine`
		a filter flow's operation is handed the transaction the update runs in
	`, async () => {
		const receivedTransactions: unknown[] = [];

		getFlowManager().addOperation('probe', (_options, context) => {
			receivedTransactions.push(context['transaction']);

			return { status: 'probed' };
		});

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.update'],
							collections: ['articles'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'probe',
							type: 'probe',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const updateTransaction = { isTransaction: true };

		await emitter.emitFilter(
			'articles.items.update',
			[{ data: { status: 'a' }, keys: [1] }],
			{ collection: 'articles' },
			{
				transaction: updateTransaction,
				database: updateTransaction,
			} as any,
		);

		expect(receivedTransactions).toEqual([updateTransaction]);
		expect(receivedTransactions[0]).toBe(updateTransaction);
	});
});

describe('the purged list of a flow run', () => {
	test(oneLine`
		a flow run outside a request reads a list of its own, one inside a request
		names its purges in the request's
	`, async () => {
		const readings: unknown[] = [];

		getFlowManager().addOperation('read-purges', async () => {
			recordScopedCachePurged([{ collection: 'articles' }]);
			readings.push(await readRequestScopedCachePurges());

			return null;
		});

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.update'],
							collections: ['articles'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'read_purges',
							type: 'read-purges',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const updateGroups = [{ data: { status: 'a' }, keys: [1] }];

		await emitter.emitFilter(
			'articles.items.update',
			updateGroups,
			{ collection: 'articles' },
		);

		const lessonsPurged = { purged: [{ collection: 'lessons' }], queuedPurges: [] };

		await requestStore.run({ scopedCachePurged: lessonsPurged }, () => {
			return emitter.emitFilter(
				'articles.items.update',
				updateGroups,
				{ collection: 'articles' },
			);
		});

		expect(readings).toEqual([
			[{ collection: 'articles' }],
			[{ collection: 'lessons' }, { collection: 'articles' }],
		]);
	});
});

describe('event flows on item creates', () => {
	test('a create flow listens on the grouped create', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.create'],
							collections: ['articles', 'directus_users'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		expect([
			emitter.hasFilterListeners('articles.items.create'),
			emitter.hasFilterListeners('users.create'),
		]).toEqual([true, true]);
	});

	test('a create filter flow sees the base event name', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.create'],
							collections: ['articles'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitFilter(
			'articles.items.create',
			[{ data: { title: 'x' } }],
			{ collection: 'articles' },
		);

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'articles.items.create',
				payload: { title: 'x' },
				collection: 'articles',
				originalPayload: { title: 'x' },
			}],
		]);
	});

	test('a create action flow receives the base event name', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'action',
							scope: ['items.create'],
							collections: ['articles'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitAction('articles.items.create', {
			payload: [{ title: 'x' }],
			keys: [7],
			collection: 'articles',
		});

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'articles.items.create',
				payload: { title: 'x' },
				key: 7,
				collection: 'articles',
			}],
		]);
	});

	test('a create flow runs on the field FieldsService emits itself', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.create'],
							collections: ['directus_fields'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const fieldAfterFlow = await emitter.emitFilter(
			'fields.create',
			{ field: 'title', type: 'string' },
			{ collection: 'articles' },
		);

		expect(fieldAfterFlow).toEqual({ status: 'stamped' });

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'fields.create',
				payload: { field: 'title', type: 'string' },
				collection: 'articles',
				originalPayload: { field: 'title', type: 'string' },
			}],
		]);
	});

	test('a create flow runs once per row the grouped create inserts', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.create'],
							collections: ['directus_fields'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const entriesAfterFlow = await emitter.emitFilter(
			'fields.create',
			[{ data: { field: 'title' } }, { key: 3 }, { data: { field: 'body' } }],
			{ collection: 'directus_fields' },
		);

		expect(entriesAfterFlow).toEqual([
			{ data: { status: 'stamped' } },
			{ key: 3 },
			{ data: { status: 'stamped' } },
		]);

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'fields.create',
				payload: { field: 'title' },
				collection: 'directus_fields',
				originalPayload: { field: 'title' },
			}],
			[{
				event: 'fields.create',
				payload: { field: 'body' },
				collection: 'directus_fields',
				originalPayload: { field: 'body' },
			}],
		]);
	});

	test('a create filter flow returning a key takes its row over', async () => {
		getFlowManager().addOperation('claim', () => 7);

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.create'],
							collections: ['articles'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'claim',
							type: 'claim',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const entriesAfterFlow = await emitter.emitFilter(
			'articles.items.create',
			[{ data: { title: 'a' } }, { key: 3 }],
			{ collection: 'articles' },
		);

		expect(entriesAfterFlow).toEqual([{ key: 7 }, { key: 3 }]);
	});

	test('a create filter flow returning null cancels its row', async () => {
		getFlowManager().addOperation('clear', () => null);

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.create'],
							collections: ['articles'],
							return: '$last',
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'clear',
							type: 'clear',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		const entriesAfterFlow = await emitter.emitFilter(
			'articles.items.create',
			[{ data: { title: 'a' } }, null],
			{ collection: 'articles' },
		);

		expect(entriesAfterFlow).toEqual([null, null]);
	});

	test('a create action flow runs on the flat create and per row', async () => {
		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'action',
							scope: ['items.create'],
							collections: ['directus_fields'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'record',
							type: 'record',
							options: {},
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitAction('fields.create', {
			payload: { field: 'title', type: 'string' },
			key: 'title',
			collection: 'articles',
		});

		await emitter.emitAction('fields.create', {
			payload: [{ field: 'body' }],
			keys: [3],
			collection: 'directus_fields',
		});

		expect(recordTrigger.mock.calls).toEqual([
			[{
				event: 'fields.create',
				payload: { field: 'title', type: 'string' },
				key: 'title',
				collection: 'articles',
			}],
			[{
				event: 'fields.create',
				payload: { field: 'body' },
				key: 3,
				collection: 'directus_fields',
			}],
		]);
	});
});

describe('a log operation of a users create', () => {
	test('redacts the nested addresses and identities of the payload', async () => {
		const recordLogOptions = vi.fn();

		getFlowManager().addOperation('log', (options) => {
			recordLogOptions(options);

			return { status: 'logged' };
		});

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.create'],
							collections: ['directus_users'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'log',
							type: 'log',
							options: { payload: '{{$trigger.payload}}' },
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitFilter(
			'users.create',
			[{
				data: {
					first_name: 'Ada',
					emails: [{ address: 'ada@x.test', primary: true }],
					identities: [{
						kind: 'mockoauth',
						value: 'ada-oauth',
						auth_data: '{"refreshToken":"r1"}',
						user_info: { sub: 'ada-oauth' },
					}],
				},
			}],
			{ collection: 'directus_users' },
		);

		expect(recordLogOptions.mock.calls).toEqual([
			[{
				payload: {
					first_name: 'Ada',
					emails: [{ address: '--redacted--', primary: true }],
					identities: [{
						kind: 'mockoauth',
						value: '--redacted--',
						auth_data: '--redacted--',
						user_info: '--redacted--',
					}],
				},
			}],
		]);
	});
});

describe('the revision of a flow run', () => {
	// `cookie` mode: the accountability's session is the live refresh token
	test('holds no session token, in its data nor its steps', async () => {
		const createRevision = vi.fn();

		getFlowManager().addOperation('echo', (options) => options);

		vi.mocked(ActivityService).mockImplementation(function () {
			return { createOne: async () => 'activity-1' } as any;
		});

		vi.mocked(RevisionsService).mockImplementation(function () {
			return { createOne: createRevision } as any;
		});

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: 'all',
						options: {
							type: 'filter',
							scope: ['items.create'],
							collections: ['articles'],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'echo',
							type: 'echo',
							options: { who: '{{$accountability}}' },
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitFilter(
			'articles.items.create',
			[{ data: { title: 'One' } }],
			{ collection: 'articles' },
			{
				database: {},
				schema: {},
				accountability: { user: 'ada', session: 'live-refresh-token' },
			} as any,
		);

		const redactedAccountability = {
			user: 'ada',
			session: '--redacted:session--',
		};

		expect(createRevision.mock.calls).toMatchObject([[{
			collection: 'directus_flows',
			item: 'flow-1',
			data: {
				steps: [{ key: 'echo', options: { who: redactedAccountability } }],
				data: {
					$accountability: redactedAccountability,
					echo: { who: redactedAccountability },
				},
			},
		}]]);
	});
});

describe('a log operation of a flow on a collection', () => {
	test.each([
		[
			'directus_user_identities',
			'user_identities.create',
			{ kind: 'github', value: '--redacted--', address: 'ada@x.test' },
		],
		[
			'directus_user_emails',
			'user_emails.create',
			{ kind: 'github', value: 'ada-sub', address: '--redacted--' },
		],
		[
			'directus_auth_events',
			'auth_events.create',
			{ kind: 'github', value: 'ada-sub', address: '--redacted--' },
		],
		[
			'articles',
			'articles.items.create',
			{ kind: 'github', value: 'ada-sub', address: 'ada@x.test' },
		],
	])('redacts what identifies a user in %s', async (
		collection,
		eventName,
		loggedPayload,
	) => {
		const recordLogOptions = vi.fn();

		getFlowManager().addOperation('log', (options) => {
			recordLogOptions(options);

			return { status: 'logged' };
		});

		vi.mocked(FlowsService).mockImplementation(function () {
			return {
				readByQuery: async (): Promise<FlowRaw[]> => {
					return [{
						id: 'flow-1',
						trigger: 'event',
						accountability: null,
						options: {
							type: 'filter',
							scope: ['items.create'],
							collections: [collection],
						},
						operation: 'op-1',
						operations: [{
							id: 'op-1',
							key: 'log',
							type: 'log',
							options: { payload: '{{$trigger}}' },
							resolve: null,
							reject: null,
							flow: 'flow-1',
						}],
					} as unknown as FlowRaw];
				},
			} as unknown as FlowsService;
		});

		await (getFlowManager() as any).load();

		await emitter.emitFilter(
			eventName,
			[{ data: { kind: 'github', value: 'ada-sub', address: 'ada@x.test' } }],
			{ collection },
		);

		expect(recordLogOptions.mock.calls).toMatchObject([
			[{ payload: { collection, payload: loggedPayload } }],
		]);
	});
});
