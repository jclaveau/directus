import type {
	Accountability,
	Query,
	QuerySyntaxVersion,
	SchemaOverview,
} from '@directus/types';
import { queryToParams } from '@directus/sdk';
import { oneLine } from '@directus/utils';
import { sanitizeQuery } from '../utils/sanitize-query.js';
import { validateQuery } from '../utils/validate-query.js';

/** Refuses a query syntax version no service reads, naming it. */
export function knownQuerySyntaxVersion(
	querySyntaxVersion: unknown,
): QuerySyntaxVersion {
	if (querySyntaxVersion !== 1 && querySyntaxVersion !== 2) {
		throw new Error(oneLine`
			No query syntax version ${JSON.stringify(querySyntaxVersion)}:
			a service reads 1 or 2
		`);
	}

	return querySyntaxVersion;
}

// The query keys of the items routes a service read answers. Their `meta`,
// `version` and `export` are refused: no service read answers a meta, merges a
// version or exports.
const serviceReadQueryKeys = [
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
];

/**
 * Turns a query of the `@directus/sdk` syntax (`fields: [{ faculty: ['name'] }]`)
 * into the one the services read (`fields: ['faculty.name']`), through the REST
 * query string and its sanitizing: dynamic variables resolve as in REST.
 */
export async function syntax1QueryOf(
	syntax2Query: Record<string, any>,
	{ schema, accountability }: {
		schema: SchemaOverview;
		accountability: Accountability | null;
	},
): Promise<Query> {
	const rawQuery = queryToParams(syntax2Query);

	for (const queryKey of Object.keys(rawQuery)) {
		if (!serviceReadQueryKeys.includes(queryKey)) {
			throw new Error(oneLine`
				Query syntax version 2 reads no query key ${JSON.stringify(queryKey)}
			`);
		}
	}

	// The REST middleware leaves an empty query empty, and defaults `fields` to
	// `*` on any other.
	if (Object.keys(rawQuery).length === 0) {
		return {};
	}

	// TODO(#610): sanitizeQuery reads the dynamic variables' data through
	// getDatabase(), not the caller's knex: on a pool of 1 (SQLite), a read
	// inside the caller's transaction would wait on it.
	const sanitizedQuery = await sanitizeQuery(
		{ fields: rawQuery['fields'] || '*', ...rawQuery },
		schema,
		accountability,
	);

	validateQuery(sanitizedQuery);

	return sanitizedQuery;
}
