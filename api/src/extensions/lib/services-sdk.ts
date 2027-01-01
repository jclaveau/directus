import {
	ErrorCode,
	ForbiddenError,
	isDirectusError,
	RouteNotFoundError,
} from '@directus/errors';
import { queryToParams, type RestCommand } from '@directus/sdk';
import { isSystemCollection } from '@directus/system-data';
import type {
	PrimaryKey,
	Query,
	ServicesSdk,
	ServicesSdkOptions,
} from '@directus/types';
import { oneLine } from '@directus/utils';
import { ItemsService } from '../../services/items.js';
import {
	mutationBatchingFromQuery,
} from '../../utils/mutation-batching-from-query.js';
import { nestedUpdatesFromQuery } from '../../utils/nested-updates-from-query.js';
import { sanitizeQuery } from '../../utils/sanitize-query.js';
import { validateQuery } from '../../utils/validate-query.js';

const itemsPathPattern = /^\/items\/([^/]+)(?:\/([^/]+))?$/;

// What the items routes read off the query string. `meta`, `version` and `export`
// are refused: the sdk's answer drops the meta, and no route here merges a version
// or exports.
const routeQueryKeys = [
	'fields',
	'limit',
	'offset',
	'page',
	'sort',
	'filter',
	'search',
	'deep',
	'alias',
	'aggregate',
	'groupBy',
	'backlink',
	'mutationBatching',
	'nestedUpdates',
];

/**
 * Runs `@directus/sdk` REST commands on the items routes through the services, on
 * the caller's `knex`, the query sanitized as the REST middleware does.
 */
export function createServicesSdk<Schema = any>(
	{ schema, accountability, knex }: ServicesSdkOptions,
): ServicesSdk<Schema> {
	return {
		request: runRestCommand as ServicesSdk<Schema>['request'],
	};

	async function runRestCommand(command: RestCommand<unknown, unknown>) {
		const requestOptions = command();
		const { path, method = 'GET', params = {}, body } = requestOptions;
		const methodAndPath = `${JSON.stringify(method)} ${JSON.stringify(path)}`;

		// Only the route, the query and the body reach the services: a header, a
		// token among them, would be dropped.
		for (const clientOptionKey of ['headers', 'onRequest', 'onResponse'] as const) {
			if (requestOptions[clientOptionKey] !== undefined) {
				throw new Error(oneLine`
					The services sdk reads no ${JSON.stringify(clientOptionKey)}
					on ${methodAndPath}
				`);
			}
		}

		const itemsPathMatch = path.match(itemsPathPattern);

		if (itemsPathMatch === null) {
			throw new Error(`The services sdk runs no ${methodAndPath}`);
		}

		const collection = decodeURIComponent(itemsPathMatch[1]!);
		const encodedPrimaryKey = itemsPathMatch[2];

		const primaryKey = encodedPrimaryKey === undefined
			? undefined
			: decodeURIComponent(encodedPrimaryKey);

		const rawQuery = queryToParams(params);

		for (const queryKey of Object.keys(rawQuery)) {
			if (!routeQueryKeys.includes(queryKey)) {
				throw new Error(oneLine`
					The services sdk reads no query ${JSON.stringify(queryKey)}
					on ${methodAndPath}
				`);
			}
		}

		// REST sanitizes the query in a middleware, before the route checks.
		// TODO(#610): sanitizeQuery reads the dynamic variables' data through
		// getDatabase(), not the caller's knex: on a pool of 1 (SQLite), a read
		// inside the caller's transaction would wait on it.
		const sanitizedQuery = await sanitizedQueryOf(
			rawQuery,
			{ schema, accountability },
		);

		if (!(collection in schema.collections)) {
			throw new ForbiddenError();
		}

		if (isSystemCollection(collection)) {
			throw new ForbiddenError({
				reason: 'Forbidden access to directus_* collections',
			});
		}

		const isSingleton = schema.collections[collection]!.singleton;

		const itemsService = new ItemsService(
			collection,
			{ schema, accountability, knex },
		);

		if (method === 'GET' && primaryKey === undefined) {
			return isSingleton
				? itemsService.readSingleton(sanitizedQuery)
				: itemsService.readByQuery(sanitizedQuery);
		}

		if (method === 'GET') {
			return await itemsService.readOne(primaryKey!, sanitizedQuery) || null;
		}

		if (method === 'DELETE' && primaryKey !== undefined) {
			await itemsService.deleteOne(primaryKey, { allowFilterCancel: true });

			return null;
		}

		const isCreateRoute = method === 'POST' && primaryKey === undefined;
		const isUpdateRoute = method === 'PATCH' && primaryKey !== undefined;

		if (!isCreateRoute && !isUpdateRoute) {
			throw new Error(`The services sdk runs no ${methodAndPath}`);
		}

		if (isSingleton) {
			throw new RouteNotFoundError({ path });
		}

		// Only the write routes read these, as in REST.
		const mutationOptions = {
			allowFilterCancel: true,
			mutationBatching: mutationBatchingFromQuery(rawQuery),
			nestedUpdates: nestedUpdatesFromQuery(rawQuery),
		} as const;

		if (isCreateRoute) {
			const payload = jsonBodyOf(body, methodAndPath);

			if (Array.isArray(payload)) {
				const createdKeys = await itemsService.createMany(payload, mutationOptions);

				// Cancelled creates come back as null, as REST drops them.
				const uncancelledKeys = createdKeys.filter((key): key is PrimaryKey => {
					return key !== null;
				});

				return readBackOrNull(() => {
					return itemsService.readMany(uncancelledKeys, sanitizedQuery);
				});
			}

			const createdKey = await itemsService.createOne(payload, mutationOptions);

			if (createdKey === null) {
				return null;
			}

			return readBackOrNull(() => {
				return itemsService.readOne(createdKey, sanitizedQuery);
			});
		}

		const updatedKey = await itemsService.updateOne(
			primaryKey!,
			jsonBodyOf(body, methodAndPath),
			mutationOptions,
		);

		return readBackOrNull(() => {
			return itemsService.readOne(updatedKey, sanitizedQuery);
		});
	}
}

// The REST middleware leaves an empty query empty, and defaults `fields` to `*`
// on any other.
async function sanitizedQueryOf(
	rawQuery: Record<string, string>,
	{ schema, accountability }: Omit<ServicesSdkOptions, 'knex'>,
): Promise<Query> {
	if (Object.keys(rawQuery).length === 0) {
		return {};
	}

	const sanitizedQuery = await sanitizeQuery(
		{ fields: rawQuery['fields'] || '*', ...rawQuery },
		schema,
		accountability,
	);

	validateQuery(sanitizedQuery);

	return sanitizedQuery;
}

// The sdk sends a JSON string; REST reads a missing body as `{}`.
function jsonBodyOf(body: unknown, methodAndPath: string) {
	if (body === undefined) {
		return {};
	}

	if (typeof body !== 'string') {
		throw new Error(`The services sdk reads no non-JSON body on ${methodAndPath}`);
	}

	return JSON.parse(body);
}

// REST answers a write whose item the user may not read back with a 204, which
// the sdk reads as `null`.
async function readBackOrNull<ReadResult>(readBack: () => Promise<ReadResult>) {
	try {
		return await readBack() ?? null;
	}
	catch (error: unknown) {
		if (isDirectusError(error, ErrorCode.Forbidden)) {
			return null;
		}

		throw error;
	}
}
