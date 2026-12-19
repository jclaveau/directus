import type { Filter, Permission, SchemaOverview } from '@directus/types';
import {
	joinFilterWithCases,
} from '../database/run-ast/lib/apply-query/join-filter-with-cases.js';
import {
	getReadRule,
} from '../permissions/modules/process-ast/lib/get-read-rule.js';
import {
	findRelatedCollection,
} from '../permissions/modules/process-ast/utils/find-related-collection.js';
import type {
	AST,
	FieldNode,
	FunctionFieldNode,
	NestedCollectionNode,
} from '../types/ast.js';
import { expandRelatedKeyFilters } from '../utils/expand-related-key-filters.js';
import { isFilterNode } from '../utils/filter-shape.js';
import { getRelationInfo } from '../utils/get-relation-info.js';
import { isEqual } from '../utils/lodash-es-used.js';
import { parseFilterKey } from '../utils/parse-filter-key.js';

type NodeFilter = { filter?: Filter | null; sort?: string[] | null };

function withRules(
	filter: Filter | null | undefined,
	rules: Filter[],
): Filter | null | undefined {
	return rules.length === 0
		? filter
		: { _and: [filter, ...rules].filter((part) => !!part) };
}

/** The filter with each plain to-many hop under a `_some`: a row of its own */
function toManyRowsApart(
	schema: SchemaOverview,
	collection: string,
	filter: Filter,
): Filter {
	return Object.fromEntries(Object.entries(filter).map(([key, value]) => {
		if ((key === '_and' || key === '_or') && Array.isArray(value)) {
			return [key, value.map((branch) => {
				return toManyRowsApart(schema, collection, branch);
			})];
		}

		const [pathField, pathScope] = key.split(':') as [string, string?];

		const { relationType } = getRelationInfo(
			schema.relations,
			collection,
			pathField,
		);

		if (relationType === null || !isFilterNode(value)) {
			return [key, value];
		}

		if (relationType === 'o2m' || relationType === 'o2a') {
			return [key, '_some' in value || '_none' in value
				? value
				: { _some: value }];
		}

		const relatedCollection = pathScope
			?? findRelatedCollection(collection, pathField, schema);

		return [key, relatedCollection === null
			? value
			: toManyRowsApart(schema, relatedCollection, value as Filter)];
	})) as Filter;
}

/**
 * A to-many hop of the permission cases joins its rows apart from the same hop of
 * the filter and sort asked for, so no condition on the one bounds the rows of the
 * other. The sort's own hops come as a condition every row meets
 */
// eslint-disable-next-line local/no-single-caller-function -- 2 callers
export function scopedCacheRowsApart(
	schema: SchemaOverview,
	collection: string,
	query: NodeFilter,
	cases: Filter[],
): { filter: Filter | null | undefined; cases: Filter[] } {
	const crossesToMany = (filter: Filter): boolean => {
		return !isEqual(toManyRowsApart(schema, collection, filter), filter);
	};

	const filter = withRules(
		query.filter && expandRelatedKeyFilters(schema, collection, query.filter),
		(query.sort ?? [])
			.map((sortField) => {
				return expandRelatedKeyFilters(
					schema,
					collection,
					sortField
						.replace(/^-/, '')
						.split('.')
						.reduceRight<Filter>((nested, key) => {
							return { [key]: nested } as Filter;
						}, { _nnull: true } as unknown as Filter),
				);
			})
			.filter(crossesToMany),
	);

	return {
		filter,
		cases: filter && crossesToMany(filter)
			? cases.map((ruleCase) => {
				return toManyRowsApart(
					schema,
					collection,
					expandRelatedKeyFilters(schema, collection, ruleCase),
				);
			})
			: cases,
	};
}

/**
 * The read as the database answers it: `applyFilter` adds the read rules of the
 * related rows to every `_some`/`_none` subquery, and `addJoin` to every to-many
 * join of the filter and sort asked for, which leaves no trace in the AST. A write
 * crossing one of those rules changes the response all the same, so the plan reads a
 * copy carrying them; the query itself still runs the original.
 */
export function scopedCacheAstWithQuantifierCases(
	schema: SchemaOverview,
	ast: AST,
	permissions: Permission[],
): AST {
	if (permissions.length === 0) {
		return ast;
	}

	// A row of its own: the rule's own hops join apart from the filter's
	const joinRuleOf = (collection: string, key: string): Filter[] => {
		const { relation, relationType } = getRelationInfo(
			schema.relations,
			collection,
			key,
		);

		if (relation === null || (relationType !== 'o2m' && relationType !== 'o2a')) {
			return [];
		}

		const readRule = getReadRule(relation.collection, permissions);

		return readRule === null || readRule.length === 0
			? []
			: [{
					[key]: {
						_some: {
							_or: readRule.map((ruleCase) => {
								return quantifyRule(relation.collection, ruleCase);
							}),
						},
					},
				} as Filter];
	};

	const quantifyFilter = (
		collection: string,
		filter: Filter,
		joinsReadableRows = false,
	): Filter => {
		const ruled = Object.fromEntries(Object.entries(filter).map(([key, value]) => {
			if ((key === '_and' || key === '_or') && Array.isArray(value)) {
				return [key, value.map((branch) => {
					return quantifyFilter(collection, branch, joinsReadableRows);
				})];
			}

			if ((key === '_some' || key === '_none') && isFilterNode(value)) {
				const readRule = getReadRule(collection, permissions) ?? [];

				return [key, joinFilterWithCases(
					quantifyFilter(collection, value as Filter, joinsReadableRows),
					readRule.map((ruleCase) => quantifyRule(collection, ruleCase)),
				)];
			}

			if (key.startsWith('_') || !isFilterNode(value)) {
				return [key, value];
			}

			const [pathField, pathScope] = key.split(':') as [string, string?];

			const relatedCollection = pathScope ?? findRelatedCollection(
				collection,
				parseFilterKey(pathField).fieldName,
				schema,
			);

			return [key, relatedCollection === null
				? value
				: quantifyFilter(relatedCollection, value as Filter, joinsReadableRows)];
		})) as Filter;

		if (!joinsReadableRows) {
			return ruled;
		}

		return withRules(ruled, Object.entries(filter)
			.filter(([, value]) => {
				return !isFilterNode(value) || Object.keys(value).some((valueKey) => {
					return valueKey !== '_some' && valueKey !== '_none';
				});
			})
			.flatMap(([key]) => joinRuleOf(collection, key)))!;
	};

	const quantifyRule = (collection: string, ruleCase: Filter): Filter => {
		return quantifyFilter(
			collection,
			expandRelatedKeyFilters(schema, collection, ruleCase),
		);
	};

	const quantifyNode = <NodeQuery extends NodeFilter>(
		collection: string,
		query: NodeQuery,
		cases: Filter[],
		aggregateCases?: Filter[],
	) => {
		const quantifyCase = (ruleCase: Filter): Filter => {
			return quantifyRule(collection, ruleCase);
		};

		const apart = scopedCacheRowsApart(
			schema,
			collection,
			query,
			cases.map(quantifyCase),
		);

		const filter = apart.filter
			&& quantifyFilter(collection, apart.filter, true);

		return {
			query: { ...query, ...(filter && { filter }) },
			cases: apart.cases,
			...(aggregateCases && { aggregateCases: aggregateCases.map(quantifyCase) }),
		};
	};

	const quantifyChildren = (
		children: (NestedCollectionNode | FieldNode | FunctionFieldNode)[],
	): (NestedCollectionNode | FieldNode | FunctionFieldNode)[] => {
		return children.map((child) => {
			if (child.type === 'field') {
				return child;
			}

			if (child.type === 'functionField') {
				const primaryKey = schema.collections[child.relatedCollection]!.primary;

				// Rows of its own, which no condition met elsewhere in the read bounds
				const everyRow = { [primaryKey]: { _nnull: true } } as Filter;

				return {
					...child,
					...quantifyNode(
						child.relatedCollection,
						child.query,
						child.cases.some((ruleCase) => Object.keys(ruleCase).length === 0)
							? [everyRow]
							: child.cases,
					),
				};
			}

			if (child.type === 'a2o') {
				const quantifiedChild = {
					...child,
					query: { ...child.query },
					cases: { ...child.cases },
					children: { ...child.children },
				};

				for (const name of child.names) {
					const { query, cases, aggregateCases } = quantifyNode(
						name,
						child.query[name] ?? {},
						child.cases[name] ?? [],
						child.aggregateCases?.[name],
					);

					quantifiedChild.query[name] = query;
					quantifiedChild.cases[name] = cases;

					if (aggregateCases) {
						quantifiedChild.aggregateCases = {
							...quantifiedChild.aggregateCases,
							[name]: aggregateCases,
						};
					}

					quantifiedChild.children[name] = quantifyChildren(
						child.children[name] ?? [],
					);
				}

				return quantifiedChild;
			}

			return {
				...child,
				...quantifyNode(
					child.name,
					child.query,
					child.cases,
					child.aggregateCases,
				),
				children: quantifyChildren(child.children),
			};
		});
	};

	return {
		...ast,
		...quantifyNode(ast.name, ast.query, ast.cases, ast.aggregateCases),
		children: quantifyChildren(ast.children),
	};
}
