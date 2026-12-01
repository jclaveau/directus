import type { Snapshot, SnapshotDiff } from '@directus/types';
import { oneLine } from '@directus/utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FieldsService } from '../services/fields.js';
import { applyDiff } from './apply-diff.js';
import { getSchema } from './get-schema.js';

const savedOrder = vi.hoisted(() => [] as string[]);

vi.mock('../database/index.js', () => {
	return { default: vi.fn() };
});

vi.mock('../database/helpers/index.js', () => {
	return {
		getHelpers: () => {
			return {
				schema: {
					preColumnChange: async () => false,
					postColumnChange: async () => undefined,
				},
			};
		},
	};
});

vi.mock('../cache.js', () => {
	return { flushCaches: vi.fn() };
});

vi.mock('../logger/index.js', () => {
	return { useLogger: () => ({ error: vi.fn() }) };
});

vi.mock('./get-schema.js', () => {
	return {
		getSchema: vi.fn(async () => ({ collections: {}, relations: [] })),
	};
});

vi.mock('./transaction.js', () => {
	return {
		transaction: vi.fn((trxKnex, runInTransaction) => {
			return runInTransaction(trxKnex);
		}),
	};
});

vi.mock('../services/collections.js', () => {
	return {
		CollectionsService: vi.fn(function () {
			return {
				createOne: vi.fn(async (
					newCollection: { collection: string; fields: { field: string }[] },
					mutationOptions: { relationalAliasesNamedLater?: true },
				) => {
					const inlineFields = newCollection.fields
						.map((inlineField) => inlineField.field);

					savedOrder.push([
						'collection',
						newCollection.collection,
						inlineFields.join(),
						String(mutationOptions.relationalAliasesNamedLater),
					].join(' '));
				}),
			};
		}),
	};
});

vi.mock('../services/fields.js', () => {
	return {
		FieldsService: vi.fn(function () {
			return {
				createField: vi.fn(async (
					collection: string,
					newField: { field: string },
				) => {
					savedOrder.push(`field ${collection}.${newField.field}`);
				}),
				updateField: vi.fn(async (
					collection: string,
					newValues: { field: string },
				) => {
					savedOrder.push(`field update ${collection}.${newValues.field}`);
				}),
			};
		}),
	};
});

vi.mock('../services/relations.js', () => {
	return {
		RelationsService: vi.fn(function () {
			return {
				createOne: vi.fn(async (
					relation: { collection: string; field: string },
				) => {
					savedOrder.push(`relation ${relation.collection}.${relation.field}`);
				}),
			};
		}),
	};
});

const snapshotDiff = {
	collections: [],
	fields: [
		{
			collection: 'pin_owner',
			field: 'owned_items',
			diff: [
				{
					kind: 'N',
					rhs: {
						collection: 'pin_owner',
						field: 'owned_items',
						type: 'alias',
						meta: { special: ['o2m'] },
					},
				},
			],
		},
		{
			collection: 'pin_item',
			field: 'owner',
			diff: [
				{
					kind: 'N',
					rhs: {
						collection: 'pin_item',
						field: 'owner',
						type: 'integer',
						meta: { special: null },
					},
				},
			],
		},
	],
	relations: [
		{
			collection: 'pin_item',
			field: 'owner',
			related_collection: 'pin_owner',
			diff: [
				{
					kind: 'N',
					rhs: {
						collection: 'pin_item',
						field: 'owner',
						related_collection: 'pin_owner',
						meta: { one_field: 'owned_items' },
					},
				},
			],
		},
	],
} as unknown as SnapshotDiff;

const currentSnapshot = {
	collections: [],
	fields: [],
	relations: [],
} as unknown as Snapshot;

afterEach(() => {
	savedOrder.length = 0;
	vi.mocked(getSchema).mockClear();
});

describe('applyDiff of a relational alias', () => {
	it('creates the alias once the relation naming it is created', async () => {
		await applyDiff(currentSnapshot, snapshotDiff, { database: {} as any });

		expect(savedOrder).toEqual([
			'field pin_item.owner',
			'relation pin_item.owner',
			'field pin_owner.owned_items',
		]);
	});

	it('rethrows the refusal of a field it creates', async () => {
		vi.mocked(FieldsService).mockImplementationOnce(function () {
			return {
				createField: vi.fn(async () => {
					throw new Error('field refused');
				}),
			} as any;
		});

		await expect(applyDiff(currentSnapshot, snapshotDiff, { database: {} as any }))
			.rejects.toEqual(new Error('field refused'));
	});

	it('reads no schema for the aliases of a diff naming none', async () => {
		await applyDiff(
			currentSnapshot,
			{ collections: [], fields: [], relations: [] } as unknown as SnapshotDiff,
			{ database: {} as any, schema: { collections: {}, relations: [] } as any },
		);

		expect(getSchema).toHaveBeenCalledTimes(2);
	});

	it(oneLine`
		edits an alias into an o2m once the relation naming it is created
	`, async () => {
		await applyDiff(
			{
				collections: [],
				fields: [
					{
						collection: 'pin_owner',
						field: 'extra',
						type: 'alias',
						meta: { special: ['alias', 'no-data'] },
					},
				],
				relations: [],
			} as unknown as Snapshot,
			{
				collections: [],
				fields: [
					{
						collection: 'pin_owner',
						field: 'extra',
						diff: [
							{
								kind: 'E',
								path: ['meta', 'special'],
								lhs: ['alias', 'no-data'],
								rhs: ['o2m'],
							},
						],
					},
				],
				relations: [
					{
						collection: 'pin_item',
						field: 'owner',
						related_collection: 'pin_owner',
						diff: [
							{
								kind: 'N',
								rhs: {
									collection: 'pin_item',
									field: 'owner',
									related_collection: 'pin_owner',
									meta: { one_field: 'extra' },
								},
							},
						],
					},
				],
			} as unknown as SnapshotDiff,
			{ database: {} as any },
		);

		expect(savedOrder).toEqual([
			'relation pin_item.owner',
			'field update pin_owner.extra',
		]);
	});

	it(oneLine`
		creates the alias of a new collection inline, for a relation to name later
	`, async () => {
		await applyDiff(
			currentSnapshot,
			{
				collections: [
					{
						collection: 'pin_owner',
						diff: [
							{
								kind: 'N',
								rhs: { collection: 'pin_owner', meta: {}, schema: {} },
							},
						],
					},
				],
				fields: [
					{
						collection: 'pin_owner',
						field: 'id',
						diff: [
							{
								kind: 'N',
								rhs: {
									collection: 'pin_owner',
									field: 'id',
									type: 'integer',
									meta: { special: null },
								},
							},
						],
					},
					...snapshotDiff.fields,
				],
				relations: snapshotDiff.relations,
			} as unknown as SnapshotDiff,
			{ database: {} as any },
		);

		expect(savedOrder).toEqual([
			'collection pin_owner id,owned_items true',
			'field pin_item.owner',
			'relation pin_item.owner',
		]);
	});
});
