import { ForbiddenError } from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability, RawField } from '@directus/types';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Knex } from 'knex';
import type { Tracker } from 'knex-mock-client';
import emitter from '../emitter.js';
import { isParsedFilter } from '../utils/parse-filter.js';
import { readMeta, withMeta } from '../utils/read-meta.js';
import { FieldsService } from './fields.js';
import { ItemsService } from './items.js';
import { PayloadService } from './payload.js';
import { RelationsService } from './relations.js';

vi.mock('../../src/database/index', () => ({
	default: vi.fn(),
	getDatabaseClient: vi.fn().mockReturnValue('postgres'),
}));

vi.mock('../utils/get-schema.js', () => ({ getSchema: vi.fn() }));

const schema = new SchemaBuilder()
	.collection('test', (c) => {
		c.field('id').uuid().primary();
	})
	.build();

const nonAdmin = { role: 'test', user: 'user-1', admin: false } as Accountability;
const admin = { role: 'admin', user: 'admin-1', admin: true } as Accountability;

class Client_PG extends MockClient {}

let db: Knex;
let tracker: Tracker;

beforeAll(() => {
	db = knex.default({ client: Client_PG });
	tracker = createTracker(db);
});

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

describe('Services / Fields', () => {
	it('its items service reads syntax 1, whatever it was given', () => {
		const service = new FieldsService({ knex: db, schema, querySyntaxVersion: 2 });

		expect(service.itemsService.querySyntaxVersion).toBe(1);
	});

	describe('createField', () => {
		it('throws ForbiddenError for non-admin user', async () => {
			const service = new FieldsService({ knex: db, schema, accountability: nonAdmin });

			const promise = service.createField('test', { field: 'foo', type: 'string' });

			await expect(promise).rejects.toThrowError(ForbiddenError);

			await expect(service.createField('test', { field: 'foo', type: 'string' })).rejects.toThrowError(
				'does not have the permission to create the field',
			);
		});
	});

	describe('createField of an unreadable $NOW', () => {
		it('refuses a validation holding one', async () => {
			const service = new FieldsService({ knex: db, schema, accountability: admin });

			await expect(service.createField('test', {
				field: 'due_on',
				type: 'date',
				meta: { validation: { due_on: { _gte: '$NOW(-1 dya)' } } } as any,
			})).rejects.toThrowError(expect.objectContaining({
				code: 'INVALID_PAYLOAD',
				message: 'Invalid payload. "$NOW(-1 dya)" holds no date adjustment.',
			}));
		});
	});

	describe('updateField of an unreadable $NOW', () => {
		it('refuses a condition rule holding one', async () => {
			const service = new FieldsService({ knex: db, schema, accountability: admin });

			await expect(service.updateField('test', {
				field: 'id',
				meta: {
					conditions: [
						{
							name: 'overdue',
							rule: { due_on: { _lt: '$NOW(-1 dya)' } },
							hidden: true,
						},
					],
				},
			} as unknown as RawField)).rejects.toThrowError(expect.objectContaining({
				code: 'INVALID_PAYLOAD',
				message: 'Invalid payload. "$NOW(-1 dya)" holds no date adjustment.',
			}));
		});
	});

	describe('updateField', () => {
		it('throws ForbiddenError for non-admin user', async () => {
			const service = new FieldsService({ knex: db, schema, accountability: nonAdmin });

			const field = { field: 'foo', type: 'string' } as RawField;

			await expect(service.updateField('test', field)).rejects.toThrowError(ForbiddenError);

			await expect(service.updateField('test', field)).rejects.toThrowError(
				'does not have the permission to update the field',
			);
		});

		it('rejects with the error the column builder throws', async () => {
			vi.spyOn(FieldsService.prototype, 'columnInfo').mockResolvedValueOnce({
				name: 'title',
				table: 'test',
				data_type: 'varchar',
			} as any);

			const service = new FieldsService({ knex: db, schema, accountability: admin });

			const promise = service.updateField(
				'test',
				{ field: 'title', type: 'illegal', schema: { is_nullable: true } } as any,
				{ emitEvents: false, autoPurgeCache: false, autoPurgeSystemCache: false },
			);

			await expect(promise).rejects.toThrowError(
				'Invalid payload. Illegal type passed: "illegal".',
			);
		});

		it('rejects a default echoing a pool phrase as a payload', async () => {
			vi.spyOn(FieldsService.prototype, 'columnInfo').mockResolvedValueOnce({
				name: 'stamp',
				table: 'test',
				data_type: 'timestamp',
			} as any);

			const service = new FieldsService({ knex: db, schema, accountability: admin });

			const promise = service.updateField(
				'test',
				{
					field: 'stamp',
					type: 'timestamp',
					schema: { default_value: 'CURRENT_TIMESTAMP((pool is probably full)' },
				} as any,
				{ emitEvents: false, autoPurgeCache: false, autoPurgeSystemCache: false },
			);

			await expect(promise).rejects.toThrowError(expect.objectContaining({
				code: 'INVALID_PAYLOAD',
				message: 'Invalid payload. Default "CURRENT_TIMESTAMP((pool is'
					+ ' probably full)" holds no precision.',
			}));
		});
	});

	describe('deleteField', () => {
		it('throws ForbiddenError for non-admin user', async () => {
			const service = new FieldsService({ knex: db, schema, accountability: nonAdmin });

			await expect(service.deleteField('test', 'foo')).rejects.toThrowError(ForbiddenError);

			await expect(service.deleteField('test', 'foo')).rejects.toThrowError(
				'does not have the permission to delete the field',
			);
		});
	});

	describe('addColumnToTable', () => {
		it.each([
			['CURRENT_TIMESTAMP(3)', 'CURRENT_TIMESTAMP(3)'],
			['CURRENT_TIMESTAMP(3)(4)', 'CURRENT_TIMESTAMP(3)'],
		])('defaults the column to %j as %j', (defaultValue, defaultSql) => {
			const column = { nullable: vi.fn(), defaultTo: vi.fn() };
			const table = { timestamp: vi.fn().mockReturnValue(column) };
			const service = new FieldsService({ knex: db, schema, accountability: admin });

			service.addColumnToTable(table as any, 'test', {
				field: 'stamp',
				type: 'timestamp',
				schema: { default_value: defaultValue },
			} as any);

			expect(column.defaultTo).toHaveBeenCalledWith(
				expect.objectContaining({ sql: defaultSql }),
			);
		});

		it.each([
			[
				'CURRENT_TIMESTAMP((3)',
				'Invalid payload. Default "CURRENT_TIMESTAMP((3)" holds no precision.',
			],
			[
				'CURRENT_TIMESTAMP()',
				'Invalid payload. Default "CURRENT_TIMESTAMP()" holds no precision.',
			],
		])('refuses the default %j with %j', (defaultValue, message) => {
			const column = { nullable: vi.fn(), defaultTo: vi.fn() };
			const table = { timestamp: vi.fn().mockReturnValue(column) };
			const service = new FieldsService({ knex: db, schema, accountability: admin });

			expect(() => {
				service.addColumnToTable(table as any, 'test', {
					field: 'stamp',
					type: 'timestamp',
					schema: { default_value: defaultValue },
				} as any);
			}).toThrowError(expect.objectContaining({ code: 'INVALID_PAYLOAD', message }));

			expect(column.defaultTo).not.toHaveBeenCalled();
		});
	});

	describe('deleteField', () => {
		it('deletes its field row by a resolved name filter', async () => {
			tracker.on.any(/alter table/).response(undefined);
			tracker.on.select(() => true).response([]);
			tracker.on.update(() => true).response(1);

			const deleteByQuery = vi
				.spyOn(ItemsService.prototype, 'deleteByQuery')
				.mockResolvedValue([]);

			await new FieldsService({
				knex: db,
				schema: new SchemaBuilder()
					.collection('articles', (c) => {
						c.field('id').id();
						c.field('$NOW').string();
					})
					.build(),
				accountability: admin,
			}).deleteField('articles', '$NOW', { emitEvents: false });

			expect(deleteByQuery).toHaveBeenCalledWith(
				{
					filter: {
						collection: { _eq: 'articles' },
						field: { _eq: '$NOW' },
					},
				},
				{ emitEvents: false, bypassEmitAction: expect.any(Function) },
			);

			expect(isParsedFilter(deleteByQuery.mock.calls[0]![0].filter)).toBe(true);
		});
	});

	describe('deleteField that rolled back', () => {
		it('fires no action of its nested relation delete', async () => {
			const emitActionSpy = vi
				.spyOn(emitter, 'emitAction')
				.mockResolvedValue(undefined);

			vi.spyOn(RelationsService.prototype, 'deleteOne')
				.mockImplementationOnce(async (_collection, _field, opts) => {
					opts!.bypassEmitAction!({
						event: 'relations.delete',
						meta: {},
						context: {},
					} as any);
				});

			tracker.on.any(/alter table/).simulateError('column refused');

			const service = new FieldsService({
				knex: db,
				schema: new SchemaBuilder()
					.collection('articles', (c) => {
						c.field('id')
							.uuid()
							.primary();

						c.field('author').m2o('authors');
					})
					.collection('authors', (c) => {
						c.field('id')
							.uuid()
							.primary();
					})
					.build(),
				accountability: admin,
			});

			await expect(service.deleteField('articles', 'author'))
				.rejects.toThrow('column refused');

			expect(emitActionSpy).not.toHaveBeenCalled();
		});
	});

	describe('readOne', () => {
		it('throws ForbiddenError when schema info cannot be retrieved', async () => {
			tracker.on.select('directus_fields').response([]);

			const service = new FieldsService({ knex: db, schema, accountability: admin });

			await expect(service.readOne('test', 'nonexistent')).rejects.toThrowError(ForbiddenError);

			await expect(service.readOne('test', 'nonexistent')).rejects.toThrowError(
				"Can't retrieve the schema info for the column 'nonexistent' of 'test'",
			);
		});
	});

	describe('columnInfo', () => {
		it('leaves the relation_alias column of directus_fields out', async () => {
			const service = new FieldsService({ knex: db, schema });

			vi.spyOn(service.schemaInspector, 'columnInfo').mockResolvedValueOnce([
				{ table: 'directus_fields', name: 'id' },
				{ table: 'directus_fields', name: 'relation_alias' },
				{ table: 'test', name: 'relation_alias' },
			] as any);

			expect(await service.columnInfo()).toEqual([
				{ table: 'directus_fields', name: 'id' },
				{ table: 'test', name: 'relation_alias' },
			]);
		});
	});

	describe('readOne of a field row', () => {
		it('leaves the relation_alias column out of the meta', async () => {
			vi.spyOn(FieldsService.prototype, 'columnInfo').mockResolvedValueOnce(
				undefined as any,
			);

			vi.spyOn(PayloadService.prototype, 'processValues').mockImplementationOnce(
				async (_action, fieldRow) => fieldRow as any,
			);

			tracker.on.select('directus_fields').response([
				{
					id: 3,
					collection: 'test',
					field: 'owned_items',
					special: 'o2m',
					relation_alias: 'owned_items',
				},
			]);

			const service = new FieldsService({ knex: db, schema, accountability: null });
			const fieldRead = await service.readOne('test', 'owned_items');

			expect(fieldRead['meta']).not.toHaveProperty('relation_alias');
		});
	});

	// Last, since the spies below survive clearAllMocks and would otherwise leak the
	// stubbed columnInfo into readOne (which needs the real one to throw).
	describe('readAll', () => {
		it('pins the result with directus_fields', async () => {
			vi.spyOn(ItemsService.prototype, 'readByQuery')
				.mockResolvedValue(withMeta([], { scopedCacheFingerprints: [] }));

			vi.spyOn(FieldsService.prototype, 'columnInfo').mockResolvedValue([]);

			tracker.on.select('directus_fields').response([]);

			const service = new FieldsService({ knex: db, schema });
			const result = await service.readAll();

			expect(readMeta(result)?.scopedCacheFingerprints).toEqual([
				{ collection: 'directus_fields' },
			]);
		});

		it('reads only the field rows of the given collection', async () => {
			const readByQuery = vi
				.spyOn(ItemsService.prototype, 'readByQuery')
				.mockResolvedValue(withMeta([], { scopedCacheFingerprints: [] }));

			vi.spyOn(FieldsService.prototype, 'columnInfo').mockResolvedValue([]);

			tracker.on.select('directus_fields').response([]);

			const service = new FieldsService({ knex: db, schema });
			await service.readAll('test');

			expect(readByQuery).toHaveBeenCalledWith({
				filter: { collection: { _eq: 'test' } },
				limit: -1,
			});

			expect(isParsedFilter(readByQuery.mock.calls[0]![0].filter)).toBe(true);
		});

		it('leaves the relation_alias column out of an alias meta', async () => {
			vi.spyOn(ItemsService.prototype, 'readByQuery')
				.mockResolvedValue(withMeta([], { scopedCacheFingerprints: [] }));

			vi.spyOn(FieldsService.prototype, 'columnInfo').mockResolvedValue([]);

			vi.spyOn(PayloadService.prototype, 'processValues').mockImplementationOnce(
				async (_action, aliasRows) => aliasRows as any,
			);

			tracker.on.select('directus_fields').response([
				{
					id: 3,
					collection: 'test',
					field: 'owned_items',
					special: 'o2m',
					relation_alias: 'owned_items',
				},
			]);

			const service = new FieldsService({ knex: db, schema });

			expect(await service.readAll('test')).toEqual([
				{
					collection: 'test',
					field: 'owned_items',
					type: 'alias',
					schema: null,
					meta: {
						id: 3,
						collection: 'test',
						field: 'owned_items',
						special: 'o2m',
					},
				},
			]);
		});
	});
});
