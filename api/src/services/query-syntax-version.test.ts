import type { Query, SchemaOverview } from '@directus/types';
import { describe, expect, test, vi } from 'vitest';
import { querySyntaxVersion1Of } from './query-syntax-version.js';

vi.mock('@directus/env', () => ({ useEnv: vi.fn().mockReturnValue({}) }));
vi.mock('../database/index.js');
vi.mock('../permissions/lib/fetch-policies.js');
vi.mock('../permissions/utils/fetch-dynamic-variable-data.js');

describe('a syntax 1 query read under syntax 2 is left unchanged', () => {
	test.each<Query>([
		{ fields: ['id', 'faculty.name'] },
		{ fields: ['id'], sort: ['-due', 'label'] },
		{ fields: ['id'], filter: { label: { _eq: 'Law' } } },
		{ fields: ['id'], filter: { label: { _eq: 'Law' }, due: { _null: true } } },
		{ fields: ['id'], filter: { due: { _gt: '$NOW' } } },
		{ fields: ['id'], filter: { label: { _eq: 'true' } } },
		{ fields: ['id'], filter: { label: { _in: ['a,b'] } } },
		{ fields: ['id'], deep: { faculty: { _limit: 2, _sort: ['name'] } } },
		{ fields: ['id'], alias: { law: 'faculty' } },
		{ aggregate: { count: ['*'] } },
		{ aggregate: { count: ['*'] }, group: ['faculty'] },
		{ fields: ['id'], limit: 2, offset: 4 },
		{ fields: ['id'], limit: 2, page: 3 },
		{ fields: ['id'], search: 'Law' },
		{ fields: ['id'], backlink: false },
		{ limit: 2 },
		{ fields: ['id'], meta: ['total_count'] },
		{ fields: ['id'], version: 'draft' },
		{ fields: ['id'], export: 'csv' },
	])('%j', async (querySyntaxVersion1) => {
		const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

		await expect(querySyntaxVersion1Of(
			querySyntaxVersion1,
			{ schema, accountability: null },
		))
			.resolves
			.toEqual(querySyntaxVersion1);
	});
});
