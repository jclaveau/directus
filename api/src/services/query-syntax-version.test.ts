import { InvalidQueryError } from '@directus/errors';
import type { Query, SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fetchPolicies } from '../permissions/lib/fetch-policies.js';
import {
	fetchDynamicVariableData,
} from '../permissions/utils/fetch-dynamic-variable-data.js';
import {
	knownQuerySyntaxVersion,
	parseQueryDynamicVariables,
	syntax1QueryOf,
} from './query-syntax-version.js';

vi.mock('@directus/env', () => {
	return { useEnv: vi.fn().mockReturnValue({ MAX_RELATIONAL_DEPTH: 10 }) };
});

vi.mock('../database/index.js');
vi.mock('../permissions/lib/fetch-policies.js');
vi.mock('../permissions/utils/fetch-dynamic-variable-data.js');

beforeEach(() => {
	vi.useFakeTimers({
		now: new Date('2027-01-01T00:00:00.000Z'),
		toFake: ['Date'],
	});
});

afterEach(() => {
	vi.useRealTimers();
});

describe('a syntax 1 query read under syntax 2 is left unchanged', () => {
	test.each<Query>([
		{ fields: ['id', 'faculty.name'] },
		{ fields: ['id'], sort: ['-due', 'label'] },
		{ fields: ['id'], filter: { label: { _eq: 'Law' } } },
		{ fields: ['id'], filter: { label: { _in: ['a,b'] } } },
		{ fields: ['id'], deep: { faculty: { _limit: 2, _sort: ['name'] } } },
		{ fields: ['id'], alias: { law: 'faculty' } },
		{ fields: ['id'], limit: 2, offset: 4 },
		{ fields: ['id'], limit: 2, page: 3 },
		{ fields: ['id'], search: 'Law' },
		{ fields: ['id'], backlink: false },
	])('%j', async (syntax1Query) => {
		const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

		await expect(syntax1QueryOf(
			syntax1Query,
			{ schema, accountability: null },
		))
			.resolves
			.toEqual(syntax1Query);
	});
});

describe('a query read under syntax 2 is read as REST reads it', () => {
	test.each<[Record<string, any>, Query]>([
		[
			{ fields: ['id', { faculty: ['name', { dean: ['email'] }] }] },
			{ fields: ['id', 'faculty.name', 'faculty.dean.email'] },
		],
		[
			{ aggregate: { count: ['*'] }, groupBy: ['faculty'] },
			{ fields: ['*'], aggregate: { count: ['*'] }, group: ['faculty'] },
		],
		[
			{ fields: ['id'], filter: { label: { _eq: 'Law' }, due: { _null: true } } },
			{
				fields: ['id'],
				filter: { _and: [{ label: { _eq: 'Law' } }, { due: { _null: true } }] },
			},
		],
		[
			{ fields: ['id'], filter: { due: { _gt: '$NOW' } } },
			{
				fields: ['id'],
				// sanitizeQuery resolves $NOW to a Date, which the Filter type omits.
				filter: { due: { _gt: new Date('2027-01-01T00:00:00.000Z') as never } },
			},
		],
		[
			{ fields: ['id'], filter: { label: { _eq: 'true' } } },
			{ fields: ['id'], filter: { label: { _eq: true } } },
		],
		[
			{ aggregate: { count: ['*'] } },
			{ fields: ['*'], aggregate: { count: ['*'] } },
		],
		[
			{ limit: 2 },
			{ fields: ['*'], limit: 2 },
		],
		[
			{},
			{},
		],
	])('%j', async (syntax2Query, syntax1Query) => {
		const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

		await expect(syntax1QueryOf(
			syntax2Query,
			{ schema, accountability: null },
		))
			.resolves
			.toEqual(syntax1Query);
	});
});

describe('a query key no items route reads is a 400, named', () => {
	test.each<[Record<string, any>, string]>([
		[
			{ aggregate: { count: ['*'] }, group: ['faculty'] },
			'Query syntax version 2 reads no query key "group"',
		],
		[
			{ fields: ['id'], meta: ['total_count'] },
			'Query syntax version 2 reads no query key "meta"',
		],
		[
			{ fields: ['id'], version: 'draft' },
			'Query syntax version 2 reads no query key "version"',
		],
		[
			{ fields: ['id'], export: 'csv' },
			'Query syntax version 2 reads no query key "export"',
		],
	])('%j', async (syntax2Query, message) => {
		const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

		await expect(syntax1QueryOf(
			syntax2Query,
			{ schema, accountability: null },
		))
			.rejects
			.toThrow(new InvalidQueryError({ reason: message }));
	});
});

describe('knownQuerySyntaxVersion', () => {
	test.each([1, 2])('reads %j', (querySyntaxVersion) => {
		expect(knownQuerySyntaxVersion(querySyntaxVersion)).toBe(querySyntaxVersion);
	});

	test.each<[unknown, string]>([
		[3, 'No query syntax version 3: a service reads 1 or 2'],
		['1', 'No query syntax version "1": a service reads 1 or 2'],
		[null, 'No query syntax version null: a service reads 1 or 2'],
	])('refuses %j, named', (querySyntaxVersion, message) => {
		expect(() => {
			return knownQuerySyntaxVersion(querySyntaxVersion);
		}).toThrow(new Error(message));
	});
});

describe('parseQueryDynamicVariables', () => {
	afterEach(() => {
		vi.mocked(fetchPolicies).mockReset();
		vi.mocked(fetchDynamicVariableData).mockReset();
	});

	const accountability = {
		user: 'user-1',
		role: null,
		roles: [],
		admin: false,
		app: false,
		ip: null,
	};

	test('resolves the filter and the deep filters, nothing else', async () => {
		const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;
		const callerKnex = { caller: true } as unknown as Knex;

		vi.mocked(fetchPolicies).mockResolvedValue(['policy-1']);

		vi.mocked(fetchDynamicVariableData).mockResolvedValue({
			$CURRENT_USER: { email: 'user-1@example.com' },
		});

		await expect(parseQueryDynamicVariables(
			{
				fields: ['id', 'faculty.name'],
				filter: {
					label: { _eq: '$CURRENT_USER.email' },
					due: { _between: '$NOW(-30 days),$NOW(-7 days)' as never },
					batch: { _eq: 'null' },
				},
				deep: { faculty: { _filter: { dean: { _eq: '$CURRENT_USER' } } } },
				search: '$NOW',
			},
			{ schema, accountability, knex: callerKnex },
		))
			.resolves
			.toStrictEqual({
				fields: ['id', 'faculty.name'],
				filter: {
					label: { _eq: 'user-1@example.com' },
					due: {
						_between: [
							new Date('2026-12-02T00:00:00.000Z'),
							new Date('2026-12-25T00:00:00.000Z'),
						],
					},
					batch: { _eq: 'null' },
				},
				deep: { faculty: { _filter: { dean: { _eq: 'user-1' } } } },
				search: '$NOW',
			});

		expect(fetchDynamicVariableData).toHaveBeenCalledWith(
			{
				dynamicVariableContext: {
					$CURRENT_USER: new Set(['email']),
					$CURRENT_ROLE: new Set(),
					$CURRENT_ROLES: new Set(),
					$CURRENT_POLICIES: new Set(),
				},
				accountability,
				policies: ['policy-1'],
			},
			{ schema, knex: callerKnex, accountability },
		);
	});

	test('resolves none of a syntax 2 query\'s data a second time', async () => {
		const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

		vi.mocked(fetchPolicies).mockResolvedValue([]);

		vi.mocked(fetchDynamicVariableData).mockResolvedValue({
			$CURRENT_USER: { first_name: '$NOW' },
		});

		const syntax1Query = await syntax1QueryOf(
			{ fields: ['id'], filter: { label: { _eq: '$CURRENT_USER.first_name' } } },
			{ schema, accountability },
		);

		await expect(parseQueryDynamicVariables(
			syntax1Query,
			{ schema, accountability, knex: {} as Knex },
		))
			.resolves
			.toStrictEqual({ fields: ['id'], filter: { label: { _eq: '$NOW' } } });

		expect(fetchDynamicVariableData).toHaveBeenCalledOnce();
	});

	test('answers a query with no filter as it is', async () => {
		const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;
		const syntax1Query = { fields: ['id'], search: '$NOW' };

		await expect(parseQueryDynamicVariables(
			syntax1Query,
			{ schema, accountability: null, knex: {} as Knex },
		))
			.resolves
			.toBe(syntax1Query);
	});
});
