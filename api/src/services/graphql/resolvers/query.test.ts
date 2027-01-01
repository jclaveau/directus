import { oneLine } from '@directus/utils';
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('../../versions.js', () => {
	return {
		VersionsService: class {
			async getVersionSaves() {
				return null;
			}
		},
	};
});

vi.mock('../schema/parse-args.js', () => {
	return { parseArgs: vi.fn(() => ({ id: '1', version: 'draft' })) };
});

vi.mock('../schema/parse-query.js', () => ({ getQuery: vi.fn(async () => ({})) }));
vi.mock('../utils/aggregate-query.js', () => ({ getAggregateQuery: vi.fn() }));

vi.mock('../utils/replace-fragments.js', () => {
	return { replaceFragmentsInSelections: vi.fn(() => [{}]) };
});

vi.mock('../../../scoped-cache/index.js', async (importOriginal) => {
	return {
		...await importOriginal<typeof import('../../../scoped-cache/index.js')>(),
		readScopedCacheEpochs: vi.fn(async () => ({ '*': '1', directus_versions: '7' })),
	};
});

import { isParsedFilter } from '../../../utils/parse-filter.js';
import type { GraphQLService } from '../index.js';
import { parseArgs } from '../schema/parse-args.js';
import { resolveQuery } from './query.js';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('resolveQuery scoped cache fingerprints', () => {
	test(oneLine`
		a version read adds the bare directus_versions fingerprint, so a write to
		the version purges the cached /graphql response
	`, async () => {
		const gql = {
			scope: 'items',
			schema: {
				collections: { articles: { primary: 'id', singleton: false } },
			},
			accountability: null,
			read: vi.fn(async () => [{ id: '1' }]),
			scopedCacheFingerprints: [],
			scopedCacheEpochs: {},
		} as unknown as GraphQLService;

		await resolveQuery(gql, {
			fieldName: 'articles_by_version',
			fieldNodes: [{ arguments: [] }],
			fragments: {},
			variableValues: {},
		} as any);

		expect(gql.scopedCacheFingerprints).toEqual([
			{ collection: 'directus_versions' },
		]);
	});

	test(oneLine`
		a version read takes the directus_versions counter, so the fill guard does
		not refuse the /graphql response as unguarded
	`, async () => {
		const gql = {
			scope: 'items',
			schema: {
				collections: { articles: { primary: 'id', singleton: false } },
			},
			accountability: null,
			read: vi.fn(async () => [{ id: '1' }]),
			scopedCacheFingerprints: [],
			scopedCacheEpochs: { '*': '1', articles: '2' },
		} as unknown as GraphQLService;

		await resolveQuery(gql, {
			fieldName: 'articles_by_version',
			fieldNodes: [{ arguments: [] }],
			fragments: {},
			variableValues: {},
		} as any);

		expect(gql.scopedCacheEpochs).toEqual({
			'*': '1',
			articles: '2',
			directus_versions: '7',
		});
	});
});

describe('resolveQuery by id', () => {
	test('compares an id $NOW as the text, its filter resolved', async () => {
		vi.mocked(parseArgs).mockReturnValueOnce({ id: '$NOW' });

		const gql = {
			scope: 'items',
			schema: {
				collections: { articles: { primary: 'id', singleton: false } },
			},
			accountability: null,
			read: vi.fn(async () => [{ id: '$NOW' }]),
			scopedCacheFingerprints: [],
			scopedCacheEpochs: {},
		} as unknown as GraphQLService;

		await resolveQuery(gql, {
			fieldName: 'articles_by_id',
			fieldNodes: [{ arguments: [] }],
			fragments: {},
			variableValues: {},
		} as any);

		expect(gql.read).toHaveBeenCalledWith('articles', {
			filter: { _and: [{}, { id: { _eq: '$NOW' } }] },
			limit: 1,
		});

		const readQuery = vi.mocked(gql.read).mock.calls[0]![1];

		expect(isParsedFilter(readQuery.filter)).toBe(true);
	});
});
