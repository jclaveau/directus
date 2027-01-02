import { useEnv } from '@directus/env';
import { ForbiddenError, InvalidQueryError } from '@directus/errors';
import type { Accountability, Aggregate, Query, SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import {
	InvalidDateAdjustmentError,
	parseFilter,
	parseJSON,
} from '@directus/utils';
import getDatabase from '../database/index.js';
import { useLogger } from '../logger/index.js';
import { fetchPolicies } from '../permissions/lib/fetch-policies.js';
import { contextHasDynamicVariables } from '../permissions/modules/process-ast/utils/context-has-dynamic-variables.js';
import { extractRequiredDynamicVariableContext } from '../permissions/utils/extract-required-dynamic-variable-context.js';
import { fetchDynamicVariableData } from '../permissions/utils/fetch-dynamic-variable-data.js';
import { Meta } from '../types/index.js';
import { markParsedFilter } from './parse-filter.js';
import type { Context } from '../permissions/types.js';
import { flatten, get, isPlainObject, merge, set } from './lodash-es-used.js';

/**
 * Sanitize the query parameters and parse them where necessary. The filters'
 * dynamic variables read their data through `knex`, the database by default.
 */
export async function sanitizeQuery(
	rawQuery: Record<string, any>,
	schema: SchemaOverview,
	accountability?: Accountability | null,
	knex?: Knex,
): Promise<Query> {
	const env = useEnv();

	const query: Query = {};

	const maxLimit = env['QUERY_LIMIT_MAX'];

	const hasMaxLimit = maxLimit !== undefined
		&& maxLimit >= 0
		&& Number.isFinite(maxLimit);

	if (rawQuery['limit'] !== undefined) {
		const limit = sanitizeLimit(rawQuery['limit']);

		if (typeof limit === 'number') {
			query.limit = limit === -1 && hasMaxLimit
				? maxLimit
				: limit;
		}
	} else if (hasMaxLimit) {
		query.limit = Math.min(env['QUERY_LIMIT_DEFAULT'], maxLimit);
	}

	if (rawQuery['fields']) {
		query.fields = sanitizeFields(rawQuery['fields']);
	}

	if (rawQuery['groupBy']) {
		query.group = sanitizeFields(rawQuery['groupBy']);
	}

	if (rawQuery['aggregate']) {
		query.aggregate = sanitizeAggregate(rawQuery['aggregate']);
	}

	if (rawQuery['sort']) {
		query.sort = sanitizeSort(rawQuery['sort']);
	}

	if (rawQuery['filter']) {
		query.filter = await sanitizeFilter(
			rawQuery['filter'],
			schema,
			accountability || null,
			knex,
		);
	}

	if (rawQuery['offset'] !== undefined) {
		query.offset = sanitizeOffset(rawQuery['offset']);
	}

	if (rawQuery['page']) {
		query.page = sanitizePage(rawQuery['page']);
	}

	if (rawQuery['meta']) {
		query.meta = sanitizeMeta(rawQuery['meta']);
	}

	if (rawQuery['search'] && typeof rawQuery['search'] === 'string') {
		query.search = rawQuery['search'];
	}

	if (rawQuery['version']) {
		query.version = rawQuery['version'];

		// whether or not to merge the relational results
		query.versionRaw = Boolean(
			'versionRaw' in rawQuery && (rawQuery['versionRaw'] === '' || rawQuery['versionRaw'] === 'true'),
		);
	}

	if (rawQuery['export']) {
		query.export = rawQuery['export'] as 'json' | 'csv';
	}

	if (rawQuery['deep'] as Record<string, any>) {
		if (!query.deep) query.deep = {};

		query.deep = await sanitizeDeep(
			rawQuery['deep'],
			schema,
			accountability,
			knex,
		);
	}

	if (rawQuery['alias']) {
		query.alias = sanitizeAlias(rawQuery['alias']);
	}

	if ('backlink' in rawQuery) {
		query.backlink = sanitizeBacklink(rawQuery['backlink']);
	}

	return query;
}

function sanitizeFields(rawFields: any) {
	if (!rawFields) return null;

	let fields: string[] = [];

	if (typeof rawFields === 'string') fields = rawFields.split(',');
	else if (Array.isArray(rawFields)) fields = rawFields as string[];

	// Case where array item includes CSV (fe fields[]=id,name):
	fields = flatten(fields.map((field) => (field.includes(',') ? field.split(',') : field)));

	fields = fields.map((field) => field.trim());

	return fields;
}

function sanitizeSort(rawSort: any) {
	let fields: string[] = [];

	if (typeof rawSort === 'string') fields = rawSort.split(',');
	else if (Array.isArray(rawSort)) fields = rawSort as string[];

	fields = fields.map((field) => field.trim());

	return fields;
}

function sanitizeAggregate(rawAggregate: any): Aggregate {
	const logger = useLogger();

	let aggregate: Aggregate = rawAggregate;

	if (typeof rawAggregate === 'string') {
		try {
			aggregate = parseJSON(rawAggregate);
		} catch {
			logger.warn('Invalid value passed for aggregate query parameter.');
		}
	}

	for (const [operation, fields] of Object.entries(aggregate)) {
		const fieldList = typeof fields === 'string'
			? (fields as string).split(',')
			: fields;

		// The validation refuses what is no string: a bad value stays a 400, no crash
		if (Array.isArray(fieldList)) {
			aggregate[operation as keyof Aggregate] = fieldList.map((field) => {
				return typeof field === 'string'
					? field.trim()
					: field;
			});
		}
	}

	return aggregate as Aggregate;
}

async function sanitizeFilter(
	rawFilter: any,
	schema: SchemaOverview,
	accountability: Accountability | null,
	knex: Knex | undefined,
) {
	let filters = rawFilter;

	if (typeof filters === 'string') {
		try {
			filters = parseJSON(filters);
		} catch {
			throw new InvalidQueryError({ reason: 'Invalid JSON for filter object' });
		}
	}

	const filterContext = accountability
		? await fetchFilterContext(filters, {
			schema,
			accountability,
			knex: knex ?? getDatabase(),
		})
		: undefined;

	try {
		return markParsedFilter(parseFilter(filters, accountability, filterContext));
	}
	catch (filterParseError) {
		if (filterParseError instanceof InvalidDateAdjustmentError) {
			throw new InvalidQueryError({ reason: filterParseError.message });
		}

		throw new InvalidQueryError({ reason: 'Invalid filter object' });
	}
}

/**
 * The data of the `$CURRENT_USER.<field>`-like dynamic variables the filters
 * read, fetched through the given knex; undefined when they read none. A field
 * the user cannot read is a 400 in every syntax; any other error is rethrown.
 */
export async function fetchFilterContext(
	filters: unknown,
	{ schema, accountability, knex }: {
		schema: SchemaOverview;
		accountability: Accountability;
		knex: Knex;
	},
) {
	const dynamicVariableContext = extractRequiredDynamicVariableContext(filters);

	if (!contextHasDynamicVariables(dynamicVariableContext)) {
		return undefined;
	}

	const context: Context = { schema, knex };

	const policies = await fetchPolicies(accountability, context);

	context.accountability = accountability;

	try {
		return await fetchDynamicVariableData(
			{
				dynamicVariableContext,
				accountability,
				policies,
			},
			context,
		);
	}
	catch (contextReadError) {
		if (contextReadError instanceof ForbiddenError) {
			throw new InvalidQueryError({ reason: 'Invalid filter object' });
		}

		throw contextReadError;
	}
}

function sanitizeLimit(rawLimit: any) {
	if (rawLimit === undefined || rawLimit === null) return null;
	return Number(rawLimit);
}

function sanitizeOffset(rawOffset: any) {
	return Number(rawOffset);
}

function sanitizePage(rawPage: any) {
	return Number(rawPage);
}

function sanitizeMeta(rawMeta: any) {
	if (rawMeta === '*') {
		return Object.values(Meta);
	}

	if (rawMeta.includes(',')) {
		return rawMeta.split(',');
	}

	if (Array.isArray(rawMeta)) {
		return rawMeta;
	}

	return [rawMeta];
}

function sanitizeBacklink(rawBacklink: unknown) {
	return rawBacklink !== false && rawBacklink !== 'false';
}

async function sanitizeDeep(
	deep: Record<string, any>,
	schema: SchemaOverview,
	accountability: Accountability | null | undefined,
	knex: Knex | undefined,
) {
	const logger = useLogger();

	const result: Record<string, any> = {};

	if (typeof deep === 'string') {
		try {
			deep = parseJSON(deep);
		} catch {
			logger.warn('Invalid value passed for deep query parameter.');
		}
	}

	await parse(deep);

	return result;

	async function parse(level: Record<string, any>, path: string[] = []) {
		const subQuery: Record<string, any> = {};
		const parsedLevel: Record<string, any> = {};

		for (const [key, value] of Object.entries(level)) {
			if (!key) break;

			if (key.startsWith('_')) {
				// Collect all sub query parameters without the leading underscore
				subQuery[key.substring(1)] = value;
			} else if (isPlainObject(value)) {
				// Awaited: a nested level reading `$CURRENT_USER.x` waits on the DB.
				await parse(value, [...path, key]);
			}
		}

		if (Object.keys(subQuery).length > 0) {
			// Sanitize the entire sub query
			const parsedSubQuery = await sanitizeQuery(
				subQuery,
				schema,
				accountability,
				knex,
			);

			for (const [parsedKey, parsedValue] of Object.entries(parsedSubQuery)) {
				parsedLevel[`_${parsedKey}`] = parsedValue;
			}
		}

		if (Object.keys(parsedLevel).length > 0) {
			// merge copies each _filter: marked again, a read resolves it once only
			const mergedDeepLevel = merge({}, get(result, path, {}), parsedLevel);

			set(result, path, markParsedFilter(mergedDeepLevel));
		}
	}
}

function sanitizeAlias(rawAlias: any) {
	const logger = useLogger();

	let alias: Record<string, string> = rawAlias;

	if (typeof rawAlias === 'string') {
		try {
			alias = parseJSON(rawAlias);
		} catch {
			logger.warn('Invalid value passed for alias query parameter.');
		}
	}

	return alias;
}
