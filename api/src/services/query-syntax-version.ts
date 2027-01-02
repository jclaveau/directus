import type {
	Accountability,
	DeepQuery,
	Filter,
	NestedDeepQuery,
	Query,
	QuerySyntaxVersion,
	SchemaOverview,
} from '@directus/types';
import { InvalidQueryError } from '@directus/errors';
import {
	type AggregateRecord,
	type Query as SdkQuery,
	queryToParams,
} from '@directus/sdk';
import { oneLine } from '@directus/utils';
import type { Knex } from 'knex';
import { isParsedFilter, parseServiceFilter } from '../utils/parse-filter.js';
import { fetchFilterContext, sanitizeQuery } from '../utils/sanitize-query.js';
import { validateQuery } from '../utils/validate-query.js';

/**
 * A query of the `@directus/sdk` syntax, read under `querySyntaxVersion: 2`:
 * the sdk's query, with the aggregate of its `aggregate` command and a groupBy.
 */
export type Syntax2Query = SdkQuery<any, any> & {
	aggregate?: AggregateRecord;
	groupBy?: string[];
};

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

/**
 * Refuses a `querySyntaxVersion` in the options of a write that reads no query,
 * naming the write: the option would read as working and change nothing.
 */
export function refuseQuerySyntaxVersion(
	writeName: string,
	writeOpts: object | undefined,
): void {
	if (
		writeOpts !== undefined
		&& 'querySyntaxVersion' in writeOpts
		&& writeOpts.querySyntaxVersion !== undefined
	) {
		throw new Error(oneLine`
			${writeName} reads no query: only updateByQuery and deleteByQuery read
			a querySyntaxVersion
		`);
	}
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
			throw new InvalidQueryError({
				reason: oneLine`
					Query syntax version 2 reads no query key ${JSON.stringify(queryKey)}
				`,
			});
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
		{ ...rawQuery, fields: rawQuery['fields'] || '*' },
		schema,
		accountability,
	);

	validateQuery(sanitizedQuery);

	return sanitizedQuery;
}

/**
 * A syntax 1 query with the dynamic variables of its filter and deep filters
 * resolved as syntax 2 resolves them, through the caller's knex. A filter
 * resolved already (a syntax 2 or REST one, a key filter) is kept as it is.
 */
export async function parseQueryDynamicVariables(
	syntax1Query: Query,
	{ schema, accountability, knex }: {
		schema: SchemaOverview;
		accountability: Accountability | null;
		knex: Knex;
	},
): Promise<Query> {
	const unparsedFilters = [
		syntax1Query.filter,
		...deepFiltersOf(syntax1Query.deep),
	].filter((queryFilter) => {
		return typeof queryFilter === 'object'
			&& queryFilter !== null
			&& !isParsedFilter(queryFilter);
	});

	if (unparsedFilters.length === 0) {
		return syntax1Query;
	}

	const filterContext = accountability
		? await fetchSyntax1FilterContext(unparsedFilters, {
			schema,
			accountability,
			knex,
		})
		: undefined;

	const parseQueryFilter = (queryFilter: Filter) => {
		if (isParsedFilter(queryFilter)) {
			return queryFilter;
		}

		return parseServiceFilter(queryFilter, accountability, filterContext);
	};

	const parsedQuery = { ...syntax1Query };

	if (syntax1Query.filter) {
		parsedQuery.filter = parseQueryFilter(syntax1Query.filter);
	}

	if (syntax1Query.deep) {
		parsedQuery.deep = parseDeepFilters(syntax1Query.deep, parseQueryFilter);
	}

	return parsedQuery;
}

/**
 * The filter context of a syntax 1 query, refused as sanitizeQuery refuses the
 * one of a REST or syntax 2 filter: a `$CURRENT_USER` field the user cannot
 * read answers the same 400 in every syntax.
 */
async function fetchSyntax1FilterContext(
	...fetchArgs: Parameters<typeof fetchFilterContext>
): ReturnType<typeof fetchFilterContext> {
	try {
		return await fetchFilterContext(...fetchArgs);
	}
	catch {
		throw new InvalidQueryError({ reason: 'Invalid filter object' });
	}
}

function deepFiltersOf(
	deepQuery: DeepQuery | NestedDeepQuery | null | undefined,
): Filter[] {
	if (!deepQuery) {
		return [];
	}

	return Object.entries(deepQuery).flatMap(([deepKey, deepValue]) => {
		if (deepKey === '_filter') {
			return [deepValue as Filter];
		}

		if (deepKey.startsWith('_') || !isDeepLevel(deepValue)) {
			return [];
		}

		return deepFiltersOf(deepValue);
	});
}

function parseDeepFilters<Deep extends DeepQuery | NestedDeepQuery>(
	deepQuery: Deep,
	parseQueryFilter: (queryFilter: Filter) => Filter,
): Deep {
	return Object.fromEntries(Object.entries(deepQuery).map(([deepKey, deepValue]) => {
		if (deepKey === '_filter' && isDeepLevel(deepValue)) {
			return [deepKey, parseQueryFilter(deepValue as Filter)];
		}

		if (deepKey.startsWith('_') || !isDeepLevel(deepValue)) {
			return [deepKey, deepValue];
		}

		return [deepKey, parseDeepFilters(deepValue, parseQueryFilter)];
	})) as Deep;
}

function isDeepLevel(deepValue: unknown): deepValue is NestedDeepQuery {
	return typeof deepValue === 'object'
		&& deepValue !== null
		&& !Array.isArray(deepValue);
}
