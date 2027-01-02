import { Kind } from 'graphql';
import { describe, expect, test } from 'vitest';
import { isParsedFilter } from '../../../utils/parse-filter.js';
import { getAggregateQuery } from './aggregate-query.js';

describe('getAggregateQuery', () => {
	test('keeps its filter resolved once its functions are replaced', async () => {
		const query = await getAggregateQuery(
			{ filter: { title: { _eq: 'draft' } } },
			[{
				kind: Kind.FIELD,
				name: { kind: Kind.NAME, value: 'count' },
				selectionSet: {
					kind: Kind.SELECTION_SET,
					selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'id' } }],
				},
			}],
			{ collections: {}, relations: [] },
			null,
		);

		expect(query).toStrictEqual({
			filter: { title: { _eq: 'draft' } },
			aggregate: { count: ['id'] },
		});

		expect(isParsedFilter(query.filter)).toBe(true);
	});
});
