import {
	ForbiddenError,
	InvalidPayloadError,
	InvalidQueryError,
	RouteNotFoundError,
} from '@directus/errors';
import {
	createItem,
	createItems,
	deleteItem,
	readItem,
	readItems,
	readSingleton,
	readUsers,
	updateItem,
	updateItems,
	updateSingleton,
	withOptions,
	withToken,
	type RestCommand,
} from '@directus/sdk';
import type { Accountability, SchemaOverview } from '@directus/types';
import { oneLine } from '@directus/utils';
import type { Knex } from 'knex';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ItemsService } from '../../services/items.js';
import { sanitizeQuery } from '../../utils/sanitize-query.js';
import { validateQuery } from '../../utils/validate-query.js';
import { createServicesSdk } from './services-sdk.js';

vi.mock('../../services/items.js', () => {
	const ItemsService = vi.fn();
	ItemsService.prototype.readByQuery = vi.fn();
	ItemsService.prototype.readSingleton = vi.fn();
	ItemsService.prototype.readOne = vi.fn();
	ItemsService.prototype.readMany = vi.fn();
	ItemsService.prototype.createOne = vi.fn();
	ItemsService.prototype.createMany = vi.fn();
	ItemsService.prototype.updateOne = vi.fn();
	ItemsService.prototype.deleteOne = vi.fn();
	return { ItemsService };
});

vi.mock('../../utils/sanitize-query.js', () => ({ sanitizeQuery: vi.fn() }));
vi.mock('../../utils/validate-query.js', () => ({ validateQuery: vi.fn() }));

afterEach(() => {
	vi.resetAllMocks();
});

const schema = {
	collections: {
		notes: { singleton: false },
		home_page: { singleton: true },
		directus_users: { singleton: false },
	},
	relations: [],
} as unknown as SchemaOverview;

const accountability = { user: 'user-1', role: 'role-1' } as Accountability;
const knex = { isTransaction: true } as unknown as Knex;

describe('reads', () => {
	test(oneLine`
		a query goes through sanitizeQuery as REST sends it, then readByQuery
	`, async () => {
		vi.mocked(sanitizeQuery).mockResolvedValueOnce({ fields: ['label'], limit: 2 });

		vi.mocked(ItemsService.prototype.readByQuery)
			.mockResolvedValueOnce([{ label: 'later' }] as never);

		const servicesSdk = createServicesSdk({ schema, accountability, knex });

		const output = await servicesSdk.request(readItems('notes', {
			fields: ['label', { author: ['name'] }],
			filter: { due: { _gt: '$NOW' } },
			sort: ['-due'],
			limit: 2,
		}));

		expect(output).toEqual([{ label: 'later' }]);

		expect(sanitizeQuery).toHaveBeenCalledWith(
			{
				fields: 'label,author.name',
				filter: '{"due":{"_gt":"$NOW"}}',
				sort: '-due',
				limit: '2',
			},
			schema,
			accountability,
		);

		expect(validateQuery).toHaveBeenCalledWith({ fields: ['label'], limit: 2 });

		expect(ItemsService).toHaveBeenCalledWith(
			'notes',
			{ schema, accountability, knex },
		);

		expect(ItemsService.prototype.readByQuery)
			.toHaveBeenCalledWith({ fields: ['label'], limit: 2 });
	});

	test('a query with no fields reads "*", as the REST middleware does', async () => {
		vi.mocked(sanitizeQuery).mockResolvedValueOnce({ fields: ['*'], limit: 1 });
		vi.mocked(ItemsService.prototype.readByQuery).mockResolvedValueOnce([] as never);

		await createServicesSdk({ schema, accountability })
			.request(readItems('notes', { limit: 1 }));

		expect(sanitizeQuery).toHaveBeenCalledWith(
			{ fields: '*', limit: '1' },
			schema,
			accountability,
		);

		expect(ItemsService).toHaveBeenCalledWith(
			'notes',
			{ schema, accountability, knex: undefined },
		);
	});

	test('an empty query is left empty, as the REST middleware does', async () => {
		vi.mocked(ItemsService.prototype.readByQuery).mockResolvedValueOnce([] as never);

		await createServicesSdk({ schema, accountability }).request(readItems('notes'));

		expect(sanitizeQuery).not.toHaveBeenCalled();
		expect(validateQuery).not.toHaveBeenCalled();
		expect(ItemsService.prototype.readByQuery).toHaveBeenCalledWith({});
	});

	test('a key reads one item, decoded from the path', async () => {
		vi.mocked(ItemsService.prototype.readOne)
			.mockResolvedValueOnce({ id: 'a b' } as never);

		const output = await createServicesSdk({ schema, accountability })
			.request(readItem('notes', 'a%20b'));

		expect(output).toEqual({ id: 'a b' });
		expect(ItemsService.prototype.readOne).toHaveBeenCalledWith('a b', {});
	});

	test(oneLine`
		a read ignores the write options, as the REST read routes do
	`, async () => {
		vi.mocked(sanitizeQuery).mockResolvedValueOnce({ fields: ['*'] });
		vi.mocked(ItemsService.prototype.readByQuery).mockResolvedValueOnce([] as never);

		const output = await createServicesSdk({ schema, accountability }).request(
			readItems('notes', { mutationBatching: 'all' } as object),
		);

		expect(output).toEqual([]);
	});

	test('a singleton reads through readSingleton', async () => {
		vi.mocked(ItemsService.prototype.readSingleton)
			.mockResolvedValueOnce({ title: 'Home' } as never);

		const output = await createServicesSdk({ schema, accountability })
			.request(readSingleton('home_page'));

		expect(output).toEqual({ title: 'Home' });
		expect(ItemsService.prototype.readSingleton).toHaveBeenCalledWith({});
	});
});

describe('writes', () => {
	test('a create reads the created item back with the query', async () => {
		vi.mocked(sanitizeQuery).mockResolvedValueOnce({ fields: ['id'] });
		vi.mocked(ItemsService.prototype.createOne).mockResolvedValueOnce(7);

		vi.mocked(ItemsService.prototype.readOne)
			.mockResolvedValueOnce({ id: 7 } as never);

		const output = await createServicesSdk({ schema, accountability, knex })
			.request(createItem('notes', { label: 'a' }, {
				fields: ['id'],
				mutationBatching: 'minimizeMutations',
			} as object));

		expect(output).toEqual({ id: 7 });

		expect(ItemsService.prototype.createOne).toHaveBeenCalledWith(
			{ label: 'a' },
			{
				allowFilterCancel: true,
				mutationBatching: 'minimizeMutations',
				nestedUpdates: undefined,
			},
		);

		expect(ItemsService.prototype.readOne)
			.toHaveBeenCalledWith(7, { fields: ['id'] });
	});

	test('a create of many reads back the items no filter cancelled', async () => {
		vi.mocked(ItemsService.prototype.createMany)
			.mockResolvedValueOnce([1, null, 3] as never);

		vi.mocked(ItemsService.prototype.readMany)
			.mockResolvedValueOnce([{ id: 1 }, { id: 3 }] as never);

		const output = await createServicesSdk({ schema, accountability })
			.request(createItems(
				'notes',
				[{ label: 'a' }, { label: 'b' }, { label: 'c' }],
			));

		expect(output).toEqual([{ id: 1 }, { id: 3 }]);
		expect(ItemsService.prototype.readMany).toHaveBeenCalledWith([1, 3], {});
	});

	test('a create a filter cancelled answers null', async () => {
		vi.mocked(ItemsService.prototype.createOne).mockResolvedValueOnce(null as never);

		const output = await createServicesSdk({ schema, accountability })
			.request(createItem('notes', { label: 'a' }));

		expect(output).toBe(null);
		expect(ItemsService.prototype.readOne).not.toHaveBeenCalled();
	});

	test('a create with no body creates {}, as REST reads it', async () => {
		vi.mocked(ItemsService.prototype.createOne).mockResolvedValueOnce(8);

		vi.mocked(ItemsService.prototype.readOne)
			.mockResolvedValueOnce({ id: 8 } as never);

		const output = await createServicesSdk({ schema, accountability })
			.request(() => ({ path: '/items/notes', method: 'POST' }));

		expect(output).toEqual({ id: 8 });

		expect(ItemsService.prototype.createOne).toHaveBeenCalledWith(
			{},
			{
				allowFilterCancel: true,
				mutationBatching: undefined,
				nestedUpdates: undefined,
			},
		);
	});

	test(oneLine`
		a create the user may not read back answers null, as REST answers 204
	`, async () => {
		vi.mocked(ItemsService.prototype.createOne).mockResolvedValueOnce(7);

		vi.mocked(ItemsService.prototype.readOne)
			.mockRejectedValueOnce(new ForbiddenError());

		const output = await createServicesSdk({ schema, accountability })
			.request(createItem('notes', { label: 'a' }));

		expect(output).toBe(null);
	});

	test('a read-back failing otherwise rejects with its error', async () => {
		vi.mocked(ItemsService.prototype.createOne).mockResolvedValueOnce(7);

		vi.mocked(ItemsService.prototype.readOne)
			.mockRejectedValueOnce(new InvalidPayloadError({ reason: 'broken' }));

		await expect(createServicesSdk({ schema, accountability })
			.request(createItem('notes', { label: 'a' })))
			.rejects
			.toThrow(new InvalidPayloadError({ reason: 'broken' }));
	});

	test('an update reads the updated item back', async () => {
		vi.mocked(ItemsService.prototype.updateOne).mockResolvedValueOnce(7);

		vi.mocked(ItemsService.prototype.readOne)
			.mockResolvedValueOnce({ id: 7 } as never);

		const output = await createServicesSdk({ schema, accountability })
			.request(updateItem('notes', 7, { label: 'b' }));

		expect(output).toEqual({ id: 7 });

		expect(ItemsService.prototype.updateOne).toHaveBeenCalledWith(
			'7',
			{ label: 'b' },
			{
				allowFilterCancel: true,
				mutationBatching: undefined,
				nestedUpdates: undefined,
			},
		);

		expect(ItemsService.prototype.readOne).toHaveBeenCalledWith(7, {});
	});

	test('an update passes the nestedUpdates query to the service', async () => {
		vi.mocked(sanitizeQuery).mockResolvedValueOnce({ fields: ['*'] });
		vi.mocked(ItemsService.prototype.updateOne).mockResolvedValueOnce(7);

		await createServicesSdk({ schema, accountability }).request(
			updateItem('notes', 7, { label: 'b' }, { nestedUpdates: 'skip' } as object),
		);

		expect(ItemsService.prototype.updateOne).toHaveBeenCalledWith(
			'7',
			{ label: 'b' },
			{
				allowFilterCancel: true,
				mutationBatching: undefined,
				nestedUpdates: 'skip',
			},
		);
	});

	test('a delete answers null, as REST answers 204', async () => {
		vi.mocked(ItemsService.prototype.deleteOne).mockResolvedValueOnce(7);

		const output = await createServicesSdk({ schema, accountability })
			.request(deleteItem('notes', 7));

		expect(output).toBe(null);

		expect(ItemsService.prototype.deleteOne)
			.toHaveBeenCalledWith('7', { allowFilterCancel: true });
	});
});

describe('refusals', () => {
	test.each<{ command: RestCommand<unknown, any>; error: Error }>([
		{
			command: readUsers(),
			error: new Error('The services sdk runs no "GET" "/users"'),
		},
		{
			command: updateItems('notes', [1, 2], { label: 'b' }),
			error: new Error('The services sdk runs no "PATCH" "/items/notes"'),
		},
		{
			command: () => ({ path: '/items/notes/7', method: 'POST', body: '{}' }),
			error: new Error('The services sdk runs no "POST" "/items/notes/7"'),
		},
		{
			command: withToken('token-1', readItems('notes')),
			error: new Error(oneLine`
				The services sdk reads no "headers"
				on "GET" "/items/notes"
			`),
		},
		{
			command: withOptions(readItems('notes'), { cache: 'no-store' }),
			error: new Error(oneLine`
				The services sdk reads no "onRequest"
				on "GET" "/items/notes"
			`),
		},
		{
			command: readItems('notes', { meta: 'total_count' } as object),
			error: new Error(oneLine`
				The services sdk reads no query "meta"
				on "GET" "/items/notes"
			`),
		},
		{
			command: readItem('notes', 7, { version: 'draft' } as object),
			error: new Error(oneLine`
				The services sdk reads no query "version"
				on "GET" "/items/notes/7"
			`),
		},
		{
			command: () => {
				return { path: '/items/notes', method: 'POST', body: new FormData() };
			},
			error: new Error(oneLine`
				The services sdk reads no non-JSON body
				on "POST" "/items/notes"
			`),
		},
		{
			command: readItems('unknown_notes'),
			error: new ForbiddenError(),
		},
		{
			command: () => ({ path: '/items/directus_users', method: 'GET' }),
			error: new ForbiddenError({
				reason: 'Forbidden access to directus_* collections',
			}),
		},
		{
			command: createItem('home_page', { title: 'Home' }),
			error: new RouteNotFoundError({ path: '/items/home_page' }),
		},
		{
			command: updateSingleton('home_page', { title: 'Home' }),
			error: new Error('The services sdk runs no "PATCH" "/items/home_page"'),
		},
		{
			command: createItem(
				'notes',
				{ label: 'a' },
				{ mutationBatching: 'all' } as object,
			),
			error: new InvalidQueryError({
				reason: oneLine`
					"mutationBatching" must be one of minimizeMutations,
					preserveMutationOrder, disableBatching
				`,
			}),
		},
	])('$error.message', async ({ command, error }) => {
		vi.mocked(sanitizeQuery).mockResolvedValue({});

		await expect(createServicesSdk({ schema, accountability }).request(command))
			.rejects
			.toThrow(error);

		expect(ItemsService.prototype.createOne).not.toHaveBeenCalled();
		expect(ItemsService.prototype.readByQuery).not.toHaveBeenCalled();
	});
});
