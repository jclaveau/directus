import type { Query, SchemaOverview } from '@directus/types';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
	knownQuerySyntaxVersion,
	querySyntaxVersion1Of,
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
	])('%j', async (querySyntaxVersion2, querySyntaxVersion1) => {
		const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

		await expect(querySyntaxVersion1Of(
			querySyntaxVersion2,
			{ schema, accountability: null },
		))
			.resolves
			.toEqual(querySyntaxVersion1);
	});
});

describe('a query key no items route reads is refused, named', () => {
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
	])('%j', async (querySyntaxVersion2, message) => {
		const schema = { collections: {}, relations: [] } as unknown as SchemaOverview;

		await expect(querySyntaxVersion1Of(
			querySyntaxVersion2,
			{ schema, accountability: null },
		))
			.rejects
			.toThrow(new Error(message));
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
