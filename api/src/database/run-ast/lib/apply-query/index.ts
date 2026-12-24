import type { Filter, Permission, Query, SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import { getHelpers } from '../../../helpers/index.js';
import { applyCaseWhen } from '../../utils/apply-case-when.js';
import type { AliasMap } from '../../../../utils/get-column-path.js';
import { getColumn } from '../../utils/get-column.js';
import { applyLimit, applyOffset } from './pagination.js';
import { applySort } from './sort.js';
import { applyFilter } from './filter/index.js';
import { applySearch } from './search.js';
import { applyAggregate } from './aggregate.js';
import type { AliasGenerator } from './create-alias-generator.js';

type ApplyQueryOptions = {
	/** The joins of the permission cases, shared with the columns' case/when */
	aliasMap?: AliasMap;
	/** The joins of the filter and sort asked for, which hold readable rows only */
	queryAliasMap?: AliasMap;
	/** False inside a permission rule: its joins read every row */
	joinsReadableRows?: boolean;
	isInnerQuery?: boolean;
	hasMultiRelationalSort?: boolean | undefined;
	groupWhenCases?: number[][] | undefined;
	groupColumnPositions?: number[] | undefined;
	filteredInSubquery?: boolean;
};

/**
 * Apply the Query to a given Knex query builder instance
 */
export default function applyQuery(
	knex: Knex,
	collection: string,
	dbQuery: Knex.QueryBuilder,
	query: Query,
	schema: SchemaOverview,
	cases: Filter[],
	permissions: Permission[],
	generateAlias: AliasGenerator,
	options?: ApplyQueryOptions,
) {
	const aliasMap: AliasMap = options?.aliasMap ?? Object.create(null);
	const queryAliasMap: AliasMap = options?.queryAliasMap ?? Object.create(null);
	const joinsReadableRows = options?.joinsReadableRows ?? true;
	let hasJoins = false;
	let hasMultiRelationalFilter = false;

	applyLimit(knex, dbQuery, query.limit);

	if (query.offset) {
		applyOffset(knex, dbQuery, query.offset);
	}

	if (query.page && query.limit && query.limit !== -1) {
		applyOffset(knex, dbQuery, query.limit * (query.page - 1));
	}

	if (query.sort && !options?.isInnerQuery && !options?.hasMultiRelationalSort) {
		const sortResult = applySort(
			knex,
			schema,
			dbQuery,
			query.sort,
			query.aggregate,
			collection,
			queryAliasMap,
			generateAlias,
			false,
			permissions,
		);

		if (!hasJoins) {
			hasJoins = sortResult.hasJoins;
		}
	}

	// `cases` are the permissions cases that are required for the current data set. We're
	// dynamically adding those into the filters that the user provided to enforce the permission
	// rules. You should be able to read an item if one or more of the cases matches. The actual case
	// is reused in the column selection case/when to dynamically return or nullify the field values
	// you're actually allowed to read

	if (query.filter && !options?.filteredInSubquery) {
		const filterResult = applyFilter(
			knex,
			schema,
			dbQuery,
			query.filter,
			collection,
			queryAliasMap,
			[],
			permissions,
			generateAlias,
			joinsReadableRows,
		);

		hasJoins ||= filterResult.hasJoins;
		hasMultiRelationalFilter = filterResult.hasMultiRelationalFilter;
	}

	if (cases.length > 0 && !options?.filteredInSubquery) {
		const casesResult = applyFilter(
			knex,
			schema,
			dbQuery,
			{ _or: cases },
			collection,
			aliasMap,
			cases,
			permissions,
			generateAlias,
		);

		hasJoins ||= casesResult.hasJoins;
		hasMultiRelationalFilter ||= casesResult.hasMultiRelationalFilter;
	}

	if (query.group) {
		const helpers = getHelpers(knex);

		const rawColumns = query.group.map((column) => {
			return getColumn(knex, collection, column, false, schema, {
				generateAlias,
			});
		});

		let columns;

		if (options?.groupWhenCases) {
			if (helpers.capabilities.supportsColumnPositionInGroupBy() && options.groupColumnPositions) {
				// This can be streamlined for databases that support reusing the alias in group by expressions
				columns = query.group.map((column, index) =>
					options.groupColumnPositions![index] !== undefined ? knex.raw(options.groupColumnPositions![index]) : column,
				);
			} else {
				// Reconstruct the columns with the case/when logic
				columns = rawColumns.map((column, index) =>
					applyCaseWhen(
						{
							columnCases: options.groupWhenCases![index]!.map((caseIndex) => cases[caseIndex]!),
							column,
							aliasMap,
							cases,
							table: collection,
							permissions,
							generateAlias,
							readsCasesByKey: options?.filteredInSubquery,
						},
						{
							knex,
							schema,
						},
					),
				);
			}

			if (query.sort && query.sort.length === 1 && query.sort[0] === query.group[0]) {
				// Special case, where the sort query is injected by the group by operation
				dbQuery.clear('order');

				let order = 'asc';

				if (query.sort[0]!.startsWith('-')) {
					order = 'desc';
				}

				dbQuery.orderBy([{ column: columns[0]!, order }]);
			}
		} else {
			columns = rawColumns;
		}

		dbQuery.groupBy(columns);
	}

	if (query.search && !options?.filteredInSubquery) {
		applySearch(
			knex,
			schema,
			dbQuery,
			query.search,
			collection,
			aliasMap,
			permissions,
			generateAlias,
		);
	}

	if (query.aggregate) {
		applyAggregate(schema, dbQuery, query.aggregate, collection, hasJoins, {
			knex,
			cases,
			permissions,
			generateAlias,
		});
	}

	return { query: dbQuery, hasJoins, hasMultiRelationalFilter };
}
