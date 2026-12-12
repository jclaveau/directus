import { ForbiddenError } from '@directus/errors';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const readByQuery = vi.fn();
const readOne = vi.fn();
const getMetaForQuery = vi.fn();

vi.mock('../services/auth-events.js', () => {
	return {
		AuthEventsService: vi.fn(function () {
			return { readByQuery, readOne };
		}),
	};
});

vi.mock('../services/meta.js', () => {
	return {
		MetaService: vi.fn(function () {
			return { getMetaForQuery };
		}),
	};
});

vi.mock('../middleware/respond.js', () => ({ respond: vi.fn() }));

const { default: router } = await import('./auth-events.js');
const { AuthEventsService } = await import('../services/auth-events.js');
const { MetaService } = await import('../services/meta.js');
const { respond } = await import('../middleware/respond.js');

describe('auth events controller', () => {
	beforeEach(() => vi.clearAllMocks());

	test('names its collection on the request', () => {
		const next = vi.fn();
		const request = {};

		// as any: the stubs carry only what the handler reads
		router.stack[0]!.handle(request as any, {} as any, next);

		expect(request).toStrictEqual({ collection: 'directus_auth_events' });
		expect(next.mock.calls).toStrictEqual([[]]);
	});

	test.each(['get', 'search'])('%s / answers the events a reader may read', async (
		httpMethod,
	) => {
		readByQuery.mockResolvedValueOnce([{ id: 'event-1', action: 'login' }]);
		getMetaForQuery.mockResolvedValueOnce({ total_count: 1 });

		const next = vi.fn();
		const response = { locals: {} };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/' && l.route.methods[httpMethod];
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				sanitizedQuery: { limit: 5, meta: ['total_count'] },
			} as any,
			response as any,
			next,
		);

		expect(vi.mocked(AuthEventsService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(vi.mocked(MetaService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(readByQuery.mock.calls).toStrictEqual([
			[{ limit: 5, meta: ['total_count'] }],
		]);

		expect(getMetaForQuery.mock.calls).toStrictEqual([
			['directus_auth_events', { limit: 5, meta: ['total_count'] }],
		]);

		expect(response.locals).toStrictEqual({
			payload: {
				data: [{ id: 'event-1', action: 'login' }],
				meta: { total_count: 1 },
			},
		});

		expect(next.mock.calls).toStrictEqual([[]]);
		expect(layer!.route!.stack[2]!.handle).toBe(respond);
	});

	test('answers null where the service returns no list', async () => {
		readByQuery.mockResolvedValueOnce(null);
		getMetaForQuery.mockResolvedValueOnce(undefined);

		const next = vi.fn();
		const response = { locals: {} };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/' && l.route.methods.get;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[1]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				sanitizedQuery: {},
			} as any,
			response as any,
			next,
		);

		expect(response.locals).toStrictEqual({
			payload: { data: null, meta: undefined },
		});
	});

	test('get /:pk answers one event', async () => {
		readOne.mockResolvedValueOnce({ id: 'event-1' });

		const next = vi.fn();
		const response = { locals: {} };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/:pk' && l.route.methods.get;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
				params: { pk: 'event-1' },
				sanitizedQuery: { fields: ['id'] },
			} as any,
			response as any,
			next,
		);

		expect(vi.mocked(AuthEventsService).mock.calls).toStrictEqual([
			[{
				accountability: { user: 'u-1' },
				schema: { collections: {}, relations: [] },
			}],
		]);

		expect(readOne.mock.calls).toStrictEqual([['event-1', { fields: ['id'] }]]);

		expect(response.locals).toStrictEqual({
			payload: { data: { id: 'event-1' } },
		});

		expect(next.mock.calls).toStrictEqual([[]]);
		expect(layer!.route!.stack[1]!.handle).toBe(respond);
	});

	test('get /:pk answers null where the service returns no event', async () => {
		readOne.mockResolvedValueOnce(undefined);

		const next = vi.fn();
		const response = { locals: {} };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/:pk' && l.route.methods.get;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-1' },
				schema: {},
				params: { pk: 'event-1' },
				sanitizedQuery: {},
			} as any,
			response as any,
			next,
		);

		expect(response.locals).toStrictEqual({ payload: { data: null } });
	});

	test('get /:pk passes on the refusal of the service', async () => {
		readOne.mockRejectedValueOnce(new ForbiddenError());

		const next = vi.fn();
		const response = { locals: {} };

		const layer = router.stack.find((l: any) => {
			return l.route?.path === '/:pk' && l.route.methods.get;
		});

		// as any: the stubs carry only what the handler reads
		await layer!.route!.stack[0]!.handle(
			{
				accountability: { user: 'u-2' },
				schema: {},
				params: { pk: 'event-1' },
				sanitizedQuery: {},
			} as any,
			response as any,
			next,
		);

		expect(next.mock.calls).toStrictEqual([[new ForbiddenError()]]);
		expect(response.locals).toStrictEqual({});
	});

	test('mounts no route that writes an event', () => {
		expect(router.stack).toMatchObject([
			{ route: undefined },
			{ route: { path: '/', methods: { get: true } } },
			{ route: { path: '/', methods: { search: true } } },
			{ route: { path: '/:pk', methods: { get: true } } },
		]);
	});
});
