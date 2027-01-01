import {
	DEFAULT_NUMERIC_PRECISION,
	DEFAULT_NUMERIC_SCALE,
	KNEX_TYPES,
} from '@directus/constants';
import { useEnv } from '@directus/env';
import {
	markParsedFilter,
	refuseUnsavableFieldMeta,
} from '../utils/parse-filter.js';
import { withoutMeta } from '../utils/read-meta.js';
import {
	ForbiddenError,
	InvalidPayloadError,
	isDirectusError,
} from '@directus/errors';
import type { Column, SchemaInspector } from '@directus/schema';
import { createInspector } from '@directus/schema';
import type {
	AbstractServiceOptions,
	Accountability,
	ActionEventParams,
	Field,
	FieldMeta,
	MutationOptions,
	RawField,
	SchemaOverview,
	Type,
} from '@directus/types';
import {
	addFieldFlag,
	getRelations,
	matchBetweenParens,
	toArray,
} from '@directus/utils';
import type Keyv from 'keyv';
import type { Knex } from 'knex';
import { clearSystemCache, getCache, getCacheValue, setCacheValue } from '../cache.js';
import { flushResponseCache } from '../scoped-cache/index.js';
import { ALIAS_TYPES, ALLOWED_DB_DEFAULT_FUNCTIONS } from '../constants.js';
import { translateDatabaseError } from '../database/errors/translate.js';
import type { Helpers } from '../database/helpers/index.js';
import { getHelpers } from '../database/helpers/index.js';
import getDatabase, { getSchemaInspector } from '../database/index.js';
import emitter from '../emitter.js';
import { fetchPermissions } from '../permissions/lib/fetch-permissions.js';
import { fetchPolicies } from '../permissions/lib/fetch-policies.js';
import { validateAccess } from '../permissions/modules/validate-access/validate-access.js';
import getDefaultValue from '../utils/get-default-value.js';
import { getSystemFieldRowsWithAuthProviders } from '../utils/get-field-system-rows.js';
import getLocalType from '../utils/get-local-type.js';
import { isEqual, isNil, merge, omit } from '../utils/lodash-es-used.js';
import { withMeta } from '../utils/read-meta.js';
import { sanitizeColumn } from '../utils/sanitize-schema.js';
import {
	clearCachesThenFireActions,
	fireNestedActionEvents,
} from '../utils/clear-caches-then-fire-actions.js';
import { shouldClearCache } from '../utils/should-clear-cache.js';
import { transactionHoldingActions } from '../utils/transaction-holding-actions.js';
import { transaction } from '../utils/transaction.js';
import { buildCollectionAndFieldRelations } from './fields/build-collection-and-field-relations.js';
import { getCollectionMetaUpdates } from './fields/get-collection-meta-updates.js';
import { getCollectionRelationList } from './fields/get-collection-relation-list.js';
import {
	findRelationalSpecial,
	isRelationAliasColumn,
	RELATION_ALIAS_COLUMN,
	unnamedRelationalAliasReason,
} from '../utils/relational-alias.js';
import { ItemsService } from './items.js';
import { PayloadService } from './payload.js';
import { RelationsService } from './relations.js';

const systemFieldRows = getSystemFieldRowsWithAuthProviders();
const env = useEnv();

// `emitEvents: false` still writes an activity row, whose action has to wait for
// the field's commit, or for the caller's own hold.
function holdActionEventIn(
	nestedActionEvents: ActionEventParams[],
	opts: MutationOptions | undefined,
) {
	return (actionEvent: ActionEventParams) => {
		return opts?.bypassEmitAction
			? opts.bypassEmitAction(actionEvent)
			: nestedActionEvents.push(actionEvent);
	};
}

export class FieldsService {
	knex: Knex;
	helpers: Helpers;
	accountability: Accountability | null;
	itemsService: ItemsService;
	payloadService: PayloadService;
	schemaInspector: SchemaInspector;
	schema: SchemaOverview;
	cache: Keyv<any> | null;
	systemCache: Keyv<any>;
	schemaCache: Keyv<any>;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex || getDatabase();
		this.helpers = getHelpers(this.knex);
		this.schemaInspector = options.knex ? createInspector(options.knex) : getSchemaInspector();
		this.accountability = options.accountability || null;

		this.itemsService = new ItemsService(
			'directus_fields',
			{ ...options, querySyntaxVersion: 1 },
		);

		this.payloadService = new PayloadService('directus_fields', options);
		this.schema = options.schema;

		const { cache, systemCache, localSchemaCache } = getCache();

		this.cache = cache;
		this.systemCache = systemCache;
		this.schemaCache = localSchemaCache;
	}

	async columnInfo(collection: string, field: string): Promise<Column>;
	async columnInfo(collection?: string): Promise<Column[]>;
	async columnInfo(collection?: string, field?: string): Promise<Column | Column[]> {
		const schemaCacheIsEnabled = Boolean(env['CACHE_SCHEMA']);

		let columnInfo: Column[] | null = null;

		if (schemaCacheIsEnabled) {
			columnInfo = await getCacheValue(this.schemaCache, 'columnInfo');
		}

		if (!columnInfo) {
			columnInfo = (await this.schemaInspector.columnInfo())
				.filter((column) => !isRelationAliasColumn(column.table, column.name));

			if (schemaCacheIsEnabled) {
				await setCacheValue(this.schemaCache, 'columnInfo', columnInfo);
			}
		}

		if (collection) {
			columnInfo = columnInfo.filter((column) => column.table === collection);
		}

		if (field) {
			return columnInfo.find((column) => column.name === field) as Column;
		}

		return columnInfo;
	}

	async readAll(collection?: string): Promise<Field[]> {
		let fields: FieldMeta[];

		if (this.accountability) {
			await validateAccess(
				{
					accountability: this.accountability,
					action: 'read',
					collection: 'directus_fields',
				},
				{
					schema: this.schema,
					knex: this.knex,
				},
			);
		}

		const nonAuthorizedItemsService = new ItemsService('directus_fields', {
			knex: this.knex,
			schema: this.schema,
		});

		if (collection) {
			fields = withoutMeta(await nonAuthorizedItemsService.readByQuery({
				// A name is data: a collection `$NOW` is compared as the text.
				filter: markParsedFilter({ collection: { _eq: collection } }),
				limit: -1,
			})) as FieldMeta[];

			fields.push(...systemFieldRows.filter((fieldMeta) => fieldMeta.collection === collection));
		} else {
			fields = withoutMeta(
				await nonAuthorizedItemsService.readByQuery({ limit: -1 }),
			) as FieldMeta[];

			fields.push(...systemFieldRows);
		}

		const columns = (await this.columnInfo(collection)).map((column) => ({
			...column,
			default_value: getDefaultValue(
				column,
				fields.find((field) => field.collection === column.table && field.field === column.name),
			),
		}));

		const columnsWithSystem = columns.map((column) => {
			const field = fields.find((field) => {
				return field.field === column.name && field.collection === column.table;
			});

			const type = getLocalType(column, field);

			const data = {
				collection: column.table,
				field: column.name,
				type: type,
				schema: column,
				meta: field || null,
			};

			return data as Field;
		});

		const aliasQuery = this.knex.select<any[]>('*').from('directus_fields');

		if (collection) {
			aliasQuery.andWhere('collection', collection);
		}

		const aliasRows = (await aliasQuery).map((aliasRow) => {
			return omit(aliasRow, RELATION_ALIAS_COLUMN);
		});

		let aliasFields = [...(await this.payloadService.processValues(
			'read',
			aliasRows,
		)) as FieldMeta[]];

		if (collection) {
			aliasFields.push(...systemFieldRows.filter((fieldMeta) => fieldMeta.collection === collection));
		} else {
			aliasFields.push(...systemFieldRows);
		}

		aliasFields = aliasFields.filter((field) => {
			const specials = toArray(field.special);

			for (const type of ALIAS_TYPES) {
				if (specials.includes(type)) return true;
			}

			return false;
		});

		const aliasFieldsAsField = aliasFields.map((field) => {
			const type = getLocalType(undefined, field);

			const data = {
				collection: field.collection,
				field: field.field,
				type,
				schema: null,
				meta: field,
			};

			return data;
		}) as Field[];

		const knownCollections = Object.keys(this.schema.collections);

		let result = [...columnsWithSystem, ...aliasFieldsAsField].filter((field) =>
			knownCollections.includes(field.collection),
		);

		// Filter the result so we only return the fields you have read access to
		if (this.accountability && this.accountability.admin !== true) {
			const policies = await fetchPolicies(this.accountability, { knex: this.knex, schema: this.schema });

			const permissions = await fetchPermissions(
				collection
					? {
							action: 'read',
							policies,
							collections: [collection],
							accountability: this.accountability,
						}
					: {
							action: 'read',
							policies,
							accountability: this.accountability,
						},
				{ knex: this.knex, schema: this.schema },
			);

			const allowedFieldsInCollection: Record<string, Set<string>> = {};

			permissions.forEach((permission) => {
				if (!allowedFieldsInCollection[permission.collection]) {
					allowedFieldsInCollection[permission.collection] = new Set();
				}

				for (const field of permission.fields ?? []) {
					allowedFieldsInCollection[permission.collection]!.add(field);
				}
			});

			if (collection && collection in allowedFieldsInCollection === false) {
				throw new ForbiddenError({
					reason: `'${this.accountability.user}' does not have permission to read fields from '${collection}'.`,
				});
			}

			result = result.filter((field) => {
				if (field.collection in allowedFieldsInCollection === false) return false;
				const allowedFields = allowedFieldsInCollection[field.collection]!;
				if (allowedFields.has('*')) return true;
				return allowedFields.has(field.field);
			});
		}

		// Update specific database type overrides
		for (const field of result) {
			field.type = this.helpers.schema.processFieldType(field);
		}

		// TODO scope by the related collection's scoped_cache_fields
		return withMeta(result, {
			scopedCacheFingerprints: [{ collection: 'directus_fields' }],
		});
	}

	async readOne(collection: string, field: string): Promise<Record<string, any>> {
		if (this.accountability && this.accountability.admin !== true) {
			await validateAccess(
				{
					accountability: this.accountability,
					action: 'read',
					collection,
				},
				{
					schema: this.schema,
					knex: this.knex,
				},
			);

			const policies = await fetchPolicies(this.accountability, { knex: this.knex, schema: this.schema });

			const permissions = await fetchPermissions(
				{ action: 'read', policies, collections: [collection], accountability: this.accountability },
				{ knex: this.knex, schema: this.schema },
			);

			let hasAccess = false;

			for (const permission of permissions) {
				if (permission.fields) {
					if (permission.fields.includes('*') || permission.fields.includes(field)) {
						hasAccess = true;
						break;
					}
				}
			}

			if (!hasAccess) {
				throw new ForbiddenError({
					reason: `'${this.accountability.user}' does not have permission to read '${collection}.${field}'`,
				});
			}
		}

		let column = undefined;
		let fieldInfo = await this.knex.select('*').from('directus_fields').where({ collection, field }).first();

		if (fieldInfo) {
			fieldInfo = (await this.payloadService.processValues(
				'read',
				omit(fieldInfo, RELATION_ALIAS_COLUMN),
			)) as FieldMeta[];
		}

		fieldInfo =
			fieldInfo ||
			systemFieldRows.find((fieldMeta) => fieldMeta.collection === collection && fieldMeta.field === field);

		try {
			column = await this.columnInfo(collection, field);
		} catch {
			// Do nothing
		}

		if (!column && !fieldInfo) {
			// 404 / InvalidPayload / CorruptedSchema?
			throw new ForbiddenError({
				reason: `Can't retrieve the schema info for the column '${field}' of '${collection}'`,
			});
		}

		const type = getLocalType(column, fieldInfo);

		const columnWithCastDefaultValue = column
			? {
					...column,
					default_value: getDefaultValue(column, fieldInfo),
				}
			: null;

		const data = {
			collection,
			field,
			type,
			meta: fieldInfo || null,
			schema: type === 'alias' ? null : columnWithCastDefaultValue,
		};

		// TODO scope by the related collection's scoped_cache_fields
		return withMeta(data, {
			scopedCacheFingerprints: [{ collection: 'directus_fields' }],
		});
	}

	async createField(
		collection: string,
		field: Partial<Field> & { field: string; type: Type | null },
		table?: Knex.CreateTableBuilder, // allows collection creation to
		opts?: MutationOptions,
	): Promise<void> {
		if (this.accountability && this.accountability.admin !== true) {
			throw new ForbiddenError({
				reason: `'${this.accountability.user}' does not have the permission to create the field '${field}' in '${collection}'`,
			});
		}

		refuseUnsavableFieldMeta(field.meta);

		const runPostColumnChange = await this.helpers.schema.preColumnChange();
		const nestedActionEvents: ActionEventParams[] = [];

		let mutationFailed = false;

		try {
			const exists =
				field.field in this.schema.collections[collection]!.fields ||
				isNil(
					await this.knex.select('id').from('directus_fields').where({ collection, field: field.field }).first(),
				) === false;

			// Check if field already exists, either as a column, or as a row in directus_fields
			if (exists) {
				throw new InvalidPayloadError({
					reason: `Field "${field.field}" already exists in collection "${collection}"`,
				});
			}

			// Add flag for specific database type overrides
			const flagToAdd = this.helpers.date.fieldFlagForField(field.type);

			if (flagToAdd) {
				addFieldFlag(field, flagToAdd);
			}

			await transactionHoldingActions(this.knex, nestedActionEvents, async (trx) => {
				const itemsService = new ItemsService('directus_fields', {
					knex: trx,
					accountability: this.accountability,
					schema: this.schema,
				});

				const hookAdjustedField =
					opts?.emitEvents !== false
						? await emitter.emitFilter(
								`fields.create`,
								field,
								{
									collection: collection,
								},
								{
									database: trx,
									schema: this.schema,
									accountability: this.accountability,
								},
							)
						: field;

				const createsColumn = Boolean(hookAdjustedField.type)
					&& ALIAS_TYPES.includes(hookAdjustedField.type!) === false;

				if (createsColumn === false) {
					await this.refuseUnnamedRelationalAlias(
						trx,
						collection,
						hookAdjustedField.field,
						hookAdjustedField.meta?.special,
					);
				}

				if (createsColumn) {
					if (table) {
						this.addColumnToTable(table, collection, hookAdjustedField as Field);
					} else {
						await trx.schema.alterTable(collection, (table) => {
							this.addColumnToTable(table, collection, hookAdjustedField as Field);
						});
					}
				}

				if (hookAdjustedField.meta) {
					const existingSortRecord: Record<'max', number | null> | undefined = await trx
						.from('directus_fields')
						.where(hookAdjustedField.meta?.group ? { collection, group: hookAdjustedField.meta.group } : { collection })
						.max('sort', { as: 'max' })
						.first();

					const newSortValue: number = existingSortRecord?.max ? existingSortRecord.max + 1 : 1;

					await itemsService.createOne(
						{
							...merge({ sort: newSortValue }, hookAdjustedField.meta),
							collection: collection,
							field: hookAdjustedField.field,
						},
						{
							emitEvents: false,
							bypassEmitAction: holdActionEventIn(nestedActionEvents, opts),
						},
					);
				}

				const actionEvent = {
					event: 'fields.create',
					meta: {
						payload: hookAdjustedField,
						key: hookAdjustedField.field,
						collection: collection,
					},
					context: {
						database: getDatabase(),
						schema: this.schema,
						accountability: this.accountability,
					},
				};

				if (opts?.bypassEmitAction) {
					opts.bypassEmitAction(actionEvent);
				} else {
					nestedActionEvents.push(actionEvent);
				}
			});
		}
		catch (mutationError) {
			mutationFailed = true;

			throw mutationError;
		}
		finally {
			await this.clearCachesThenFireNestedActions(
				nestedActionEvents,
				mutationFailed,
				opts,
				runPostColumnChange,
			);
		}
	}

	async updateField(collection: string, field: RawField, opts?: MutationOptions): Promise<string> {
		if (this.accountability && this.accountability.admin !== true) {
			throw new ForbiddenError({
				reason: `'${this.accountability.user}' does not have the permission to update the field '${field}' in '${collection}'`,
			});
		}

		refuseUnsavableFieldMeta(field.meta);

		const runPostColumnChange = await this.helpers.schema.preColumnChange();
		const nestedActionEvents: ActionEventParams[] = [];

		const holdActionEvent = holdActionEventIn(nestedActionEvents, opts);

		// 'type' is required for further checks on schema update
		if (field.schema && !field.type) {
			const existingType = this.schema.collections[collection]?.fields[field.field]?.type;
			if (existingType) field.type = existingType;
		}

		let mutationFailed = false;

		try {
			const hookAdjustedField =
				opts?.emitEvents !== false
					? await emitter.emitFilter(
							`fields.update`,
							field,
							{
								keys: [field.field],
								collection: collection,
							},
							{
								database: this.knex,
								schema: this.schema,
								accountability: this.accountability,
							},
						)
					: field;

			const record = field.meta
				? await this.knex.select('id').from('directus_fields').where({ collection, field: field.field }).first()
				: null;

			if (
				hookAdjustedField.type &&
				(hookAdjustedField.type === 'alias' ||
					this.schema.collections[collection]!.fields[field.field]?.type === 'alias') &&
				hookAdjustedField.type !== (this.schema.collections[collection]!.fields[field.field]?.type ?? 'alias')
			) {
				throw new InvalidPayloadError({ reason: 'Alias type cannot be changed' });
			}

			const isExistingAlias = this.schema.collections[collection]
				?.fields[field.field]?.alias === true;

			if (isExistingAlias && hookAdjustedField.meta?.special !== undefined) {
				await this.refuseUnnamedRelationalAlias(
					this.knex,
					collection,
					hookAdjustedField.field,
					hookAdjustedField.meta.special,
				);
			}

			if (hookAdjustedField.schema) {
				const existingColumn = await this.columnInfo(collection, hookAdjustedField.field);

				if (existingColumn.is_primary_key) {
					if (hookAdjustedField.schema?.is_nullable === true) {
						throw new InvalidPayloadError({ reason: 'Primary key cannot be null' });
					}
				}

				// Sanitize column only when applying snapshot diff as opts is only passed from /utils/apply-diff.ts
				const columnToCompare =
					opts?.bypassLimits && opts.autoPurgeSystemCache === false ? sanitizeColumn(existingColumn) : existingColumn;

				if (!isEqual(columnToCompare, hookAdjustedField.schema)) {
					try {
						await transaction(this.knex, async (trx) => {
							// Synchronous: knex never awaits the callback, so an async one
							// turns a refused column into an unhandled rejection and a
							// reported success.
							await trx.schema.alterTable(collection, (table) => {
								if (!hookAdjustedField.schema) return;
								this.addColumnToTable(table, collection, field, existingColumn);
							});

							// Drop a unique/index that was toggled off. Guarded against the index not
							// physically existing (#35) — Directus decides from its own metadata, so a
							// missing/renamed index would otherwise throw and fail the whole update.
							if (field.schema?.is_unique === false && existingColumn?.is_unique === true) {
								await this.helpers.schema.dropUniqueIfExists(trx, collection, field.field);
							}

							if (field.schema?.is_indexed === false && existingColumn?.is_indexed === true) {
								await this.helpers.schema.dropIndexIfExists(trx, collection, field.field);
							}
						});
					} catch (err: any) {
						// A refusal thrown before the DDL is not a driver error to translate
						if (isDirectusError(err)) {
							throw err;
						}

						throw await translateDatabaseError(err, field, this.knex);
					}
				}
			}

			if (hookAdjustedField.meta) {
				if (record) {
					await this.itemsService.updateOne(
						record.id,
						{
							...hookAdjustedField.meta,
							collection: collection,
							field: hookAdjustedField.field,
						},
						{ emitEvents: false, bypassEmitAction: holdActionEvent },
					);
				} else {
					await this.itemsService.createOne(
						{
							...hookAdjustedField.meta,
							collection: collection,
							field: hookAdjustedField.field,
						},
						{ emitEvents: false, bypassEmitAction: holdActionEvent },
					);
				}
			}

			const actionEvent = {
				event: 'fields.update',
				meta: {
					payload: hookAdjustedField,
					keys: [hookAdjustedField.field],
					collection: collection,
				},
				context: {
					database: getDatabase(),
					schema: this.schema,
					accountability: this.accountability,
				},
			};

			if (opts?.bypassEmitAction) {
				opts.bypassEmitAction(actionEvent);
			} else {
				nestedActionEvents.push(actionEvent);
			}

			return field.field;
		}
		catch (mutationError) {
			mutationFailed = true;

			throw mutationError;
		}
		finally {
			await this.clearCachesThenFireNestedActions(
				nestedActionEvents,
				mutationFailed,
				opts,
				runPostColumnChange,
			);
		}
	}

	async updateFields(collection: string, fields: RawField[], opts?: MutationOptions): Promise<string[]> {
		const nestedActionEvents: ActionEventParams[] = [];

		let mutationFailed = false;

		try {
			const fieldNames = [];

			for (const field of fields) {
				fieldNames.push(
					await this.updateField(collection, field, {
						autoPurgeCache: false,
						autoPurgeSystemCache: false,
						bypassEmitAction: (params) => nestedActionEvents.push(params),
					}),
				);
			}

			return fieldNames;
		}
		catch (mutationError) {
			mutationFailed = true;

			throw mutationError;
		}
		finally {
			await this.clearCachesThenFireNestedActions(
				nestedActionEvents,
				mutationFailed,
				opts,
			);
		}
	}

	async deleteField(collection: string, field: string, opts?: MutationOptions): Promise<void> {
		if (this.accountability && this.accountability.admin !== true) {
			throw new ForbiddenError({
				reason: `'${this.accountability.user}' does not have the permission to delete the field '${field}' in '${collection}'`,
			});
		}

		const runPostColumnChange = await this.helpers.schema.preColumnChange();
		const nestedActionEvents: ActionEventParams[] = [];

		let mutationFailed = false;

		try {
			if (opts?.emitEvents !== false) {
				await emitter.emitFilter(
					'fields.delete',
					[field],
					{
						collection: collection,
					},
					{
						database: this.knex,
						schema: this.schema,
						accountability: this.accountability,
					},
				);
			}

			await transactionHoldingActions(this.knex, nestedActionEvents, async (trx) => {
				const relations = getRelations(this.schema.relations, collection, field);

				const relationsService = new RelationsService({
					knex: trx,
					accountability: this.accountability,
					schema: this.schema,
				});

				for (const relation of relations) {
					const isM2O = relation.collection === collection && relation.field === field;

					// If the current field is a m2o, delete the related o2m if it exists and remove the relationship
					if (isM2O) {
						await relationsService.deleteOne(collection, field, {
							autoPurgeSystemCache: false,
							bypassEmitAction: (params) =>
								opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params),
						});
					}

					// If the current field is a o2m, just delete the one field config from the relation
					if (!isM2O && relation.meta?.one_field) {
						await trx('directus_relations')
							.update({ one_field: null })
							.where({ many_collection: relation.collection, many_field: relation.field });
					}
				}

				// Delete field only after foreign key constraints are removed
				if (
					this.schema.collections[collection] &&
					field in this.schema.collections[collection]!.fields &&
					this.schema.collections[collection]!.fields[field]!.alias === false
				) {
					await trx.schema.table(collection, (table) => {
						table.dropColumn(field);
					});
				}

				const { collectionRelationTree, fieldToCollectionList } = await buildCollectionAndFieldRelations(
					this.schema.relations,
				);

				const collectionRelationList = getCollectionRelationList(collection, collectionRelationTree);

				const collectionMetaQuery = trx
					.queryBuilder()
					.select('collection', 'archive_field', 'sort_field', 'item_duplication_fields')
					.from('directus_collections')
					.where({ collection });

				if (collectionRelationList.size !== 0) {
					collectionMetaQuery.orWhere(function () {
						this.whereIn('collection', Array.from(collectionRelationList)).whereNotNull('item_duplication_fields');
					});
				}

				const collectionMetas = await collectionMetaQuery;

				const collectionMetaUpdates = getCollectionMetaUpdates(
					collection,
					field,
					collectionMetas,
					this.schema.collections,
					fieldToCollectionList,
				);

				for (const meta of collectionMetaUpdates) {
					await trx('directus_collections').update(meta.updates).where({ collection: meta.collection });
				}

				// Cleanup directus_fields
				const metaRow = await trx
					.select('collection', 'field')
					.from('directus_fields')
					.where({ collection, field })
					.first();

				if (metaRow) {
					// Handle recursive FK constraints
					await trx('directus_fields')
						.update({ group: null })
						.where({ group: metaRow.field, collection: metaRow.collection });
				}

				const itemsService = new ItemsService('directus_fields', {
					knex: trx,
					accountability: this.accountability,
					schema: this.schema,
				});

				await itemsService.deleteByQuery(
					{
						// A name is data: a field `$NOW` is compared as the text.
						filter: markParsedFilter({
							collection: { _eq: collection },
							field: { _eq: field },
						}),
					},
					{
						emitEvents: false,
						bypassEmitAction: holdActionEventIn(nestedActionEvents, opts),
					},
				);
			});

			const actionEvent = {
				event: 'fields.delete',
				meta: {
					payload: [field],
					collection: collection,
				},
				context: {
					database: this.knex,
					schema: this.schema,
					accountability: this.accountability,
				},
			};

			if (opts?.bypassEmitAction) {
				opts.bypassEmitAction(actionEvent);
			} else {
				nestedActionEvents.push(actionEvent);
			}
		}
		catch (mutationError) {
			mutationFailed = true;

			throw mutationError;
		}
		finally {
			await this.clearCachesThenFireNestedActions(
				nestedActionEvents,
				mutationFailed,
				opts,
				runPostColumnChange,
			);
		}
	}

	/**
	 * A relational alias no relation names is read as a column, and the read
	 * then fails on a column the table does not hold.
	 */
	private async refuseUnnamedRelationalAlias(
		knex: Knex,
		collection: string,
		fieldName: string,
		fieldSpecial: string | string[] | null | undefined,
	): Promise<void> {
		const relationalSpecial = findRelationalSpecial(fieldSpecial);

		if (relationalSpecial === undefined) {
			return;
		}

		const namingRelation = await knex
			.select('id')
			.from('directus_relations')
			.where({ one_collection: collection, one_field: fieldName })
			.first();

		if (namingRelation === undefined) {
			throw new InvalidPayloadError({
				reason: unnamedRelationalAliasReason(
					collection,
					fieldName,
					relationalSpecial,
				),
			});
		}
	}

	public addColumnToTable(
		table: Knex.CreateTableBuilder,
		collection: string,
		field: RawField | Field,
		existing: Column | null = null,
	): void {
		let column: Knex.ColumnBuilder;

		// Don't attempt to add a DB column for alias / corrupt fields
		if (field.type === 'alias' || field.type === 'unknown') return;

		if (field.schema?.has_auto_increment) {
			if (field.type === 'bigInteger') {
				column = table.bigIncrements(field.field);
			} else {
				column = table.increments(field.field);
			}
		} else if (field.type === 'string') {
			column = table.string(field.field, field.schema?.max_length ?? existing?.max_length ?? undefined);
		} else if (['float', 'decimal'].includes(field.type)) {
			const type = field.type as 'float' | 'decimal';

			column = table[type](
				field.field,
				field.schema?.numeric_precision ?? existing?.numeric_precision ?? DEFAULT_NUMERIC_PRECISION,
				field.schema?.numeric_scale ?? existing?.numeric_scale ?? DEFAULT_NUMERIC_SCALE,
			);
		} else if (field.type === 'csv') {
			column = table.text(field.field);
		} else if (field.type === 'hash') {
			column = table.string(field.field, 255);
		} else if (field.type === 'dateTime') {
			column = table.dateTime(field.field, { useTz: false });
		} else if (field.type === 'timestamp') {
			column = table.timestamp(field.field, { useTz: true });
		} else if (field.type.startsWith('geometry')) {
			column = this.helpers.st.createColumn(table, field);
		} else if (KNEX_TYPES.includes(field.type as (typeof KNEX_TYPES)[number])) {
			column = table[field.type as (typeof KNEX_TYPES)[number]](field.field);
		} else {
			throw new InvalidPayloadError({ reason: `Illegal type passed: "${field.type}"` });
		}

		/**
		 * The column nullability must be set on every alter or it will be dropped
		 * This is due to column.alter() not being incremental per https://knexjs.org/guide/schema-builder.html#alter
		 */
		this.helpers.schema.setNullable(column, field, existing);

		/**
		 * The default value must be set on every alter or it will be dropped
		 * This is due to column.alter() not being incremental per https://knexjs.org/guide/schema-builder.html#alter
		 */

		const defaultValue =
			field.schema?.default_value !== undefined ? field.schema?.default_value : existing?.default_value;

		if (defaultValue !== undefined) {
			const newDefaultValueIsString = typeof defaultValue === 'string';
			const newDefaultIsNowFunction = newDefaultValueIsString && defaultValue.toLowerCase() === 'now()';
			const newDefaultIsCurrentTimestamp = newDefaultValueIsString && defaultValue === 'CURRENT_TIMESTAMP';
			const newDefaultIsSetToCurrentTime = newDefaultIsNowFunction || newDefaultIsCurrentTimestamp;
			const newDefaultIsAFunction = newDefaultValueIsString && ALLOWED_DB_DEFAULT_FUNCTIONS.includes(defaultValue);

			const newDefaultIsTimestampWithPrecision =
				newDefaultValueIsString && defaultValue.includes('CURRENT_TIMESTAMP(') && defaultValue.includes(')');

			if (newDefaultIsSetToCurrentTime) {
				column.defaultTo(this.knex.fn.now());
			} else if (newDefaultIsTimestampWithPrecision) {
				const timestampPrecision = Number(matchBetweenParens(defaultValue)?.[1]);

				if (Number.isNaN(timestampPrecision)) {
					throw new InvalidPayloadError({
						reason: `Default ${JSON.stringify(defaultValue)} holds no precision`,
					});
				}

				column.defaultTo(this.knex.fn.now(timestampPrecision));
			} else if (newDefaultIsAFunction) {
				column.defaultTo(this.knex.raw(defaultValue));
			} else {
				column.defaultTo(defaultValue);
			}
		}

		if (field.schema?.is_primary_key) {
			column.primary().notNullable();
		} else if (!existing?.is_primary_key) {
			// primary key will already have unique/index constraints
			if (field.schema?.is_unique === true) {
				if (!existing || existing.is_unique === false) {
					column.unique({ indexName: this.helpers.schema.generateIndexName('unique', collection, field.field) });
				}
			}

			if (field.schema?.is_indexed === true) {
				if (!existing || existing.is_indexed === false) {
					column.index(this.helpers.schema.generateIndexName('index', collection, field.field));
				}
			}

			// Dropping an existing unique/index when toggled off is handled in updateField via
			// helpers.schema.dropUniqueIfExists / dropIndexIfExists. It needs an async existence
			// check on dialects without native IF EXISTS, which can't run inside this synchronous
			// alterTable builder.
		}

		if (existing) {
			column.alter();
		}
	}

	private async clearCachesThenFireNestedActions(
		nestedActionEvents: ActionEventParams[],
		mutationFailed: boolean,
		opts?: MutationOptions,
		runPostColumnChange = false,
	): Promise<void> {
		await clearCachesThenFireActions(
			async () => {
				if (runPostColumnChange) {
					await this.helpers.schema.postColumnChange();
				}

				if (shouldClearCache(this.cache, opts)) {
					await flushResponseCache(this.cache);
				}

				if (opts?.autoPurgeSystemCache !== false) {
					await clearSystemCache({ autoPurgeCache: opts?.autoPurgeCache });
				}
			},
			() => fireNestedActionEvents(nestedActionEvents, opts),
			mutationFailed,
		);
	}
}
