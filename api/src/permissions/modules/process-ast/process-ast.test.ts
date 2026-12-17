import { ForbiddenError, InvalidQueryError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability } from '@directus/types';
import { beforeEach, expect, test, vi } from 'vitest';
import type { AST } from '../../../types/ast.js';
import { fetchPermissions } from '../../lib/fetch-permissions.js';
import { fetchPolicies } from '../../lib/fetch-policies.js';
import type { Context } from '../../types.js';
import { processAst } from './process-ast.js';

vi.mock('../../lib/fetch-policies.js');
vi.mock('../../lib/fetch-permissions.js');

vi.mock('../../../services/permissions.js', () => ({
	PermissionsService: vi.fn(),
}));

vi.mock('../../../services/access.js', () => ({
	AccessService: vi.fn(),
}));

beforeEach(() => {
	vi.clearAllMocks();

	vi.mocked(fetchPolicies).mockResolvedValue([]);
	vi.mocked(fetchPermissions).mockResolvedValue([]);
});

test('Returns AST unmodified if accountability is null', async () => {
	const schema = new SchemaBuilder()
		.collection('test-collection', (c) => {
			c.field('id').id();
		})
		.build();

	const ast = { type: 'root', name: 'test-collection', children: [] } as unknown as AST;
	const accountability = null;

	const output = await processAst({ action: 'read', accountability, ast }, { schema } as Context);

	expect(output).toBe(ast);
});

test('Returns AST unmodified and unverified is current user is admin', async () => {
	const schema = new SchemaBuilder()
		.collection('test-collection', (c) => {
			c.field('id').id();
		})
		.build();

	const ast = { type: 'root', name: 'test-collection', children: [] } as unknown as AST;
	const accountability = { user: null, roles: [], admin: true } as unknown as Accountability;

	const output = await processAst({ accountability, action: 'read', ast }, { schema } as Context);

	expect(output).toBe(ast);
});

test('Validates all paths existence in AST if accountability is null', async () => {
	const ast = { type: 'root', name: 'test-collection', children: [] } as unknown as AST;
	const schema = new SchemaBuilder().build();
	const accountability = null;

	await expect(async () =>
		processAst({ action: 'read', accountability, ast }, { schema } as Context),
	).rejects.toThrowError(ForbiddenError);
});

test('Validates all paths existence in AST if current user is admin', async () => {
	const ast = { type: 'root', name: 'test-collection', children: [] } as unknown as AST;
	const schema = new SchemaBuilder().build();
	const accountability = { admin: true } as unknown as Accountability;

	await expect(async () =>
		processAst({ action: 'read', accountability, ast }, { schema } as Context),
	).rejects.toThrowError(ForbiddenError);
});

test('Validates all paths in AST and throws if no permissions match', async () => {
	const schema = new SchemaBuilder()
		.collection('test-collection', (c) => {
			c.field('id').id();
		})
		.build();

	const ast = { type: 'root', name: 'test-collection', children: [] } as unknown as AST;
	const accountability = { user: null, roles: [] } as unknown as Accountability;

	vi.mocked(fetchPolicies).mockResolvedValue(['test-policy-1']);

	await expect(
		async () => await processAst({ action: 'read', ast, accountability }, { schema } as Context),
	).rejects.toThrowError(ForbiddenError);

	expect(fetchPermissions).toHaveBeenCalledWith(
		{
			accountability,
			action: 'read',
			policies: ['test-policy-1'],
			collections: ['test-collection'],
		},
		{
			schema,
		},
	);
});

test('Injects permission cases for the provided AST', async () => {
	const ast = {
		type: 'root',
		name: 'test-collection',
		children: [
			{
				type: 'field',
				fieldKey: 'test-field-a',
				name: 'test-field-a',
			},
		],
	} as unknown as AST;

	const schema = new SchemaBuilder()
		.collection('test-collection', (c) => {
			c.field('test-field-a').id();
		})
		.build();

	const accountability = { user: null, roles: [] } as unknown as Accountability;

	vi.mocked(fetchPolicies).mockResolvedValue(['test-policy-1']);

	vi.mocked(fetchPermissions).mockResolvedValue([
		{
			policy: 'test-policy-1',
			collection: 'test-collection',
			action: 'read',
			fields: ['*'],
			permissions: { status: { _eq: 'published' } },
			validation: null,
			presets: null,
		},
	]);

	await processAst({ ast, action: 'read', accountability }, { schema } as Context);

	expect(ast).toEqual({
		type: 'root',
		name: 'test-collection',
		cases: [
			{
				status: {
					_eq: 'published',
				},
			},
		],
		children: [
			{
				type: 'field',
				fieldKey: 'test-field-a',
				name: 'test-field-a',
				whenCase: [0],
			},
		],
	});
});

test('refuses a permission filter naming a computed user field', async () => {
	const ast = {
		type: 'root',
		name: 'directus_users',
		children: [{ type: 'field', fieldKey: 'id', name: 'id' }],
	} as unknown as AST;

	const schema = new SchemaBuilder()
		.collection('directus_users', (c) => {
			c.field('id').uuid()
				.primary();

			c.field('primary_email').string();
		})
		.build();

	const accountability = { user: null, roles: [] } as unknown as Accountability;

	vi.mocked(fetchPolicies).mockResolvedValue(['test-policy-1']);

	vi.mocked(fetchPermissions).mockResolvedValue([
		{
			policy: 'test-policy-1',
			collection: 'directus_users',
			action: 'read',
			fields: ['*'],
			permissions: { primary_email: { _eq: 'ada@example.com' } },
			validation: null,
			presets: null,
		},
	]);

	await expect(processAst(
		{ ast, action: 'read', accountability },
		{ schema } as Context,
	)).rejects.toStrictEqual(new InvalidQueryError({
		reason: '"primary_email" of "directus_users" is computed after the read,'
			+ ' so it can\'t be filtered, sorted, grouped or aggregated',
	}));
});

test('refuses a permission filter reaching a computed user field', async () => {
	const ast = {
		type: 'root',
		name: 'articles',
		children: [{ type: 'field', fieldKey: 'id', name: 'id' }],
	} as unknown as AST;

	const schema = new SchemaBuilder()
		.collection('articles', (c) => {
			c.field('id').id();
			c.field('owner').m2o('directus_users');
		})
		.collection('directus_users', (c) => {
			c.field('id').uuid()
				.primary();

			c.field('primary_identifier').string();
		})
		.build();

	const accountability = { user: null, roles: [] } as unknown as Accountability;

	vi.mocked(fetchPolicies).mockResolvedValue(['test-policy-1']);

	vi.mocked(fetchPermissions).mockResolvedValue([
		{
			policy: 'test-policy-1',
			collection: 'articles',
			action: 'read',
			fields: ['*'],
			permissions: {
				_and: [{ owner: { primary_identifier: { _eq: 'ada' } } }],
			},
			validation: null,
			presets: null,
		},
	]);

	await expect(processAst(
		{ ast, action: 'read', accountability },
		{ schema } as Context,
	)).rejects.toStrictEqual(new InvalidQueryError({
		reason: '"primary_identifier" of "directus_users" is computed after the'
			+ ' read, so it can\'t be filtered, sorted, grouped or aggregated',
	}));
});
