import { ALIAS_TYPES, ALLOWED_DB_DEFAULT_FUNCTIONS } from "../constants.js";
import { isEqual, isNil, merge, omit } from "../utils/lodash-es-used.js";
import { RELATION_ALIAS_COLUMN, findRelationalSpecial, isRelationAliasColumn, unnamedRelationalAliasReason } from "../utils/relational-alias.js";
import { transaction } from "../utils/transaction.js";
import { getHelpers } from "../database/helpers/index.js";
import database_default, { getSchemaInspector } from "../database/index.js";
import emitter_default from "../emitter.js";
import { flushResponseCache } from "../scoped-cache/purge.js";
import "../scoped-cache/index.js";
import { clearSystemCache, getCache, getCacheValue, setCacheValue } from "../cache.js";
import { withMeta, withoutMeta } from "../utils/read-meta.js";
import { fetchPolicies } from "../permissions/lib/fetch-policies.js";
import { refuseUnsavableFieldMeta } from "../utils/parse-filter.js";
import { fetchPermissions } from "../permissions/lib/fetch-permissions.js";
import { validateAccess } from "../permissions/modules/validate-access/validate-access.js";
import { translateDatabaseError } from "../database/errors/translate.js";
import { PayloadService } from "./payload.js";
import { shouldClearCache } from "../utils/should-clear-cache.js";
import { transactionHoldingActions } from "../utils/transaction-holding-actions.js";
import { ItemsService } from "./items.js";
import getLocalType from "../utils/get-local-type.js";
import getDefaultValue from "../utils/get-default-value.js";
import { getSystemFieldRowsWithAuthProviders } from "../utils/get-field-system-rows.js";
import { sanitizeColumn } from "../utils/sanitize-schema.js";
import { buildCollectionAndFieldRelations } from "./fields/build-collection-and-field-relations.js";
import { getCollectionMetaUpdates } from "./fields/get-collection-meta-updates.js";
import { getCollectionRelationList } from "./fields/get-collection-relation-list.js";
import { RelationsService } from "./relations.js";
import { clearCachesThenFireActions, fireNestedActionEvents } from "../utils/clear-caches-then-fire-actions.js";
import { useEnv } from "@directus/env";
import { ForbiddenError, InvalidPayloadError, isDirectusError } from "@directus/errors";
import { addFieldFlag, getRelations, matchBetweenParens, toArray } from "@directus/utils";
import { DEFAULT_NUMERIC_PRECISION, DEFAULT_NUMERIC_SCALE, KNEX_TYPES } from "@directus/constants";
import { createInspector } from "@directus/schema";

//#region src/services/fields.ts
const env = useEnv();
function holdActionEventIn(nestedActionEvents, opts) {
	return (actionEvent) => {
		return opts?.bypassEmitAction ? opts.bypassEmitAction(actionEvent) : nestedActionEvents.push(actionEvent);
	};
}
var FieldsService = class {
	knex;
	helpers;
	accountability;
	itemsService;
	payloadService;
	schemaInspector;
	schema;
	cache;
	systemCache;
	schemaCache;
	constructor(options) {
		this.knex = options.knex || database_default();
		this.helpers = getHelpers(this.knex);
		this.schemaInspector = options.knex ? createInspector(options.knex) : getSchemaInspector();
		this.accountability = options.accountability || null;
		this.itemsService = new ItemsService("directus_fields", options);
		this.payloadService = new PayloadService("directus_fields", options);
		this.schema = options.schema;
		const { cache, systemCache, localSchemaCache } = getCache();
		this.cache = cache;
		this.systemCache = systemCache;
		this.schemaCache = localSchemaCache;
	}
	async columnInfo(collection, field) {
		const schemaCacheIsEnabled = Boolean(env["CACHE_SCHEMA"]);
		let columnInfo = null;
		if (schemaCacheIsEnabled) columnInfo = await getCacheValue(this.schemaCache, "columnInfo");
		if (!columnInfo) {
			columnInfo = (await this.schemaInspector.columnInfo()).filter((column) => !isRelationAliasColumn(column.table, column.name));
			if (schemaCacheIsEnabled) await setCacheValue(this.schemaCache, "columnInfo", columnInfo);
		}
		if (collection) columnInfo = columnInfo.filter((column) => column.table === collection);
		if (field) return columnInfo.find((column) => column.name === field);
		return columnInfo;
	}
	async readAll(collection) {
		const systemFieldRows = getSystemFieldRowsWithAuthProviders();
		let fields;
		if (this.accountability) await validateAccess({
			accountability: this.accountability,
			action: "read",
			collection: "directus_fields"
		}, {
			schema: this.schema,
			knex: this.knex
		});
		const nonAuthorizedItemsService = new ItemsService("directus_fields", {
			knex: this.knex,
			schema: this.schema
		});
		if (collection) {
			fields = withoutMeta(await nonAuthorizedItemsService.readByQuery({
				filter: { collection: { _eq: collection } },
				limit: -1
			}));
			fields.push(...systemFieldRows.filter((fieldMeta) => fieldMeta.collection === collection));
		} else {
			fields = withoutMeta(await nonAuthorizedItemsService.readByQuery({ limit: -1 }));
			fields.push(...systemFieldRows);
		}
		const columnsWithSystem = (await this.columnInfo(collection)).map((column) => ({
			...column,
			default_value: getDefaultValue(column, fields.find((field) => field.collection === column.table && field.field === column.name))
		})).map((column) => {
			const field = fields.find((field$1) => {
				return field$1.field === column.name && field$1.collection === column.table;
			});
			const type = getLocalType(column, field);
			return {
				collection: column.table,
				field: column.name,
				type,
				schema: column,
				meta: field || null
			};
		});
		const aliasQuery = this.knex.select("*").from("directus_fields");
		if (collection) aliasQuery.andWhere("collection", collection);
		const aliasRows = (await aliasQuery).map((aliasRow) => {
			return omit(aliasRow, RELATION_ALIAS_COLUMN);
		});
		let aliasFields = [...await this.payloadService.processValues("read", aliasRows)];
		if (collection) aliasFields.push(...systemFieldRows.filter((fieldMeta) => fieldMeta.collection === collection));
		else aliasFields.push(...systemFieldRows);
		aliasFields = aliasFields.filter((field) => {
			const specials = toArray(field.special);
			for (const type of ALIAS_TYPES) if (specials.includes(type)) return true;
			return false;
		});
		const aliasFieldsAsField = aliasFields.map((field) => {
			const type = getLocalType(void 0, field);
			return {
				collection: field.collection,
				field: field.field,
				type,
				schema: null,
				meta: field
			};
		});
		const knownCollections = Object.keys(this.schema.collections);
		let result = [...columnsWithSystem, ...aliasFieldsAsField].filter((field) => knownCollections.includes(field.collection));
		if (this.accountability && this.accountability.admin !== true) {
			const policies = await fetchPolicies(this.accountability, {
				knex: this.knex,
				schema: this.schema
			});
			const permissions = await fetchPermissions(collection ? {
				action: "read",
				policies,
				collections: [collection],
				accountability: this.accountability
			} : {
				action: "read",
				policies,
				accountability: this.accountability
			}, {
				knex: this.knex,
				schema: this.schema
			});
			const allowedFieldsInCollection = {};
			permissions.forEach((permission) => {
				if (!allowedFieldsInCollection[permission.collection]) allowedFieldsInCollection[permission.collection] = /* @__PURE__ */ new Set();
				for (const field of permission.fields ?? []) allowedFieldsInCollection[permission.collection].add(field);
			});
			if (collection && collection in allowedFieldsInCollection === false) throw new ForbiddenError({ reason: `'${this.accountability.user}' does not have permission to read fields from '${collection}'.` });
			result = result.filter((field) => {
				if (field.collection in allowedFieldsInCollection === false) return false;
				const allowedFields = allowedFieldsInCollection[field.collection];
				if (allowedFields.has("*")) return true;
				return allowedFields.has(field.field);
			});
		}
		for (const field of result) field.type = this.helpers.schema.processFieldType(field);
		return withMeta(result, { scopedCacheFingerprints: [{ collection: "directus_fields" }] });
	}
	async readOne(collection, field) {
		const systemFieldRows = getSystemFieldRowsWithAuthProviders();
		if (this.accountability && this.accountability.admin !== true) {
			await validateAccess({
				accountability: this.accountability,
				action: "read",
				collection
			}, {
				schema: this.schema,
				knex: this.knex
			});
			const permissions = await fetchPermissions({
				action: "read",
				policies: await fetchPolicies(this.accountability, {
					knex: this.knex,
					schema: this.schema
				}),
				collections: [collection],
				accountability: this.accountability
			}, {
				knex: this.knex,
				schema: this.schema
			});
			let hasAccess = false;
			for (const permission of permissions) if (permission.fields) {
				if (permission.fields.includes("*") || permission.fields.includes(field)) {
					hasAccess = true;
					break;
				}
			}
			if (!hasAccess) throw new ForbiddenError({ reason: `'${this.accountability.user}' does not have permission to read '${collection}.${field}'` });
		}
		let column = void 0;
		let fieldInfo = await this.knex.select("*").from("directus_fields").where({
			collection,
			field
		}).first();
		if (fieldInfo) fieldInfo = await this.payloadService.processValues("read", omit(fieldInfo, RELATION_ALIAS_COLUMN));
		fieldInfo = fieldInfo || systemFieldRows.find((fieldMeta) => fieldMeta.collection === collection && fieldMeta.field === field);
		try {
			column = await this.columnInfo(collection, field);
		} catch {}
		if (!column && !fieldInfo) throw new ForbiddenError({ reason: `Can't retrieve the schema info for the column '${field}' of '${collection}'` });
		const type = getLocalType(column, fieldInfo);
		const columnWithCastDefaultValue = column ? {
			...column,
			default_value: getDefaultValue(column, fieldInfo)
		} : null;
		return withMeta({
			collection,
			field,
			type,
			meta: fieldInfo || null,
			schema: type === "alias" ? null : columnWithCastDefaultValue
		}, { scopedCacheFingerprints: [{ collection: "directus_fields" }] });
	}
	async createField(collection, field, table, opts) {
		if (this.accountability && this.accountability.admin !== true) throw new ForbiddenError({ reason: `'${this.accountability.user}' does not have the permission to create the field '${field}' in '${collection}'` });
		refuseUnsavableFieldMeta(field.meta);
		const runPostColumnChange = await this.helpers.schema.preColumnChange();
		const nestedActionEvents = [];
		let mutationFailed = false;
		try {
			if (field.field in this.schema.collections[collection].fields || isNil(await this.knex.select("id").from("directus_fields").where({
				collection,
				field: field.field
			}).first()) === false) throw new InvalidPayloadError({ reason: `Field "${field.field}" already exists in collection "${collection}"` });
			const flagToAdd = this.helpers.date.fieldFlagForField(field.type);
			if (flagToAdd) addFieldFlag(field, flagToAdd);
			await transactionHoldingActions(this.knex, nestedActionEvents, async (trx) => {
				const itemsService = new ItemsService("directus_fields", {
					knex: trx,
					accountability: this.accountability,
					schema: this.schema
				});
				const hookAdjustedField = opts?.emitEvents !== false ? await emitter_default.emitFilter(`fields.create`, field, { collection }, {
					database: trx,
					schema: this.schema,
					accountability: this.accountability
				}) : field;
				const createsColumn = Boolean(hookAdjustedField.type) && ALIAS_TYPES.includes(hookAdjustedField.type) === false;
				if (createsColumn === false) await this.refuseUnnamedRelationalAlias(trx, collection, hookAdjustedField.field, hookAdjustedField.meta?.special);
				if (createsColumn) if (table) this.addColumnToTable(table, collection, hookAdjustedField);
				else await trx.schema.alterTable(collection, (table$1) => {
					this.addColumnToTable(table$1, collection, hookAdjustedField);
				});
				if (hookAdjustedField.meta) {
					const existingSortRecord = await trx.from("directus_fields").where(hookAdjustedField.meta?.group ? {
						collection,
						group: hookAdjustedField.meta.group
					} : { collection }).max("sort", { as: "max" }).first();
					const newSortValue = existingSortRecord?.max ? existingSortRecord.max + 1 : 1;
					await itemsService.createOne({
						...merge({ sort: newSortValue }, hookAdjustedField.meta),
						collection,
						field: hookAdjustedField.field
					}, {
						emitEvents: false,
						bypassEmitAction: holdActionEventIn(nestedActionEvents, opts)
					});
				}
				const actionEvent = {
					event: "fields.create",
					meta: {
						payload: hookAdjustedField,
						key: hookAdjustedField.field,
						collection
					},
					context: {
						database: database_default(),
						schema: this.schema,
						accountability: this.accountability
					}
				};
				if (opts?.bypassEmitAction) opts.bypassEmitAction(actionEvent);
				else nestedActionEvents.push(actionEvent);
			});
		} catch (mutationError) {
			mutationFailed = true;
			throw mutationError;
		} finally {
			await this.clearCachesThenFireNestedActions(nestedActionEvents, mutationFailed, opts, runPostColumnChange);
		}
	}
	async updateField(collection, field, opts) {
		if (this.accountability && this.accountability.admin !== true) throw new ForbiddenError({ reason: `'${this.accountability.user}' does not have the permission to update the field '${field}' in '${collection}'` });
		refuseUnsavableFieldMeta(field.meta);
		const runPostColumnChange = await this.helpers.schema.preColumnChange();
		const nestedActionEvents = [];
		const holdActionEvent = holdActionEventIn(nestedActionEvents, opts);
		if (field.schema && !field.type) {
			const existingType = this.schema.collections[collection]?.fields[field.field]?.type;
			if (existingType) field.type = existingType;
		}
		let mutationFailed = false;
		try {
			const hookAdjustedField = opts?.emitEvents !== false ? await emitter_default.emitFilter(`fields.update`, field, {
				keys: [field.field],
				collection
			}, {
				database: this.knex,
				schema: this.schema,
				accountability: this.accountability
			}) : field;
			const record = field.meta ? await this.knex.select("id").from("directus_fields").where({
				collection,
				field: field.field
			}).first() : null;
			if (hookAdjustedField.type && (hookAdjustedField.type === "alias" || this.schema.collections[collection].fields[field.field]?.type === "alias") && hookAdjustedField.type !== (this.schema.collections[collection].fields[field.field]?.type ?? "alias")) throw new InvalidPayloadError({ reason: "Alias type cannot be changed" });
			if (this.schema.collections[collection]?.fields[field.field]?.alias === true && hookAdjustedField.meta?.special !== void 0) await this.refuseUnnamedRelationalAlias(this.knex, collection, hookAdjustedField.field, hookAdjustedField.meta.special);
			if (hookAdjustedField.schema) {
				const existingColumn = await this.columnInfo(collection, hookAdjustedField.field);
				if (existingColumn.is_primary_key) {
					if (hookAdjustedField.schema?.is_nullable === true) throw new InvalidPayloadError({ reason: "Primary key cannot be null" });
				}
				if (!isEqual(opts?.bypassLimits && opts.autoPurgeSystemCache === false ? sanitizeColumn(existingColumn) : existingColumn, hookAdjustedField.schema)) try {
					await transaction(this.knex, async (trx) => {
						await trx.schema.alterTable(collection, (table) => {
							if (!hookAdjustedField.schema) return;
							this.addColumnToTable(table, collection, field, existingColumn);
						});
						if (field.schema?.is_unique === false && existingColumn?.is_unique === true) await this.helpers.schema.dropUniqueIfExists(trx, collection, field.field);
						if (field.schema?.is_indexed === false && existingColumn?.is_indexed === true) await this.helpers.schema.dropIndexIfExists(trx, collection, field.field);
					});
				} catch (err) {
					if (isDirectusError(err)) throw err;
					throw await translateDatabaseError(err, field, this.knex);
				}
			}
			if (hookAdjustedField.meta) if (record) await this.itemsService.updateOne(record.id, {
				...hookAdjustedField.meta,
				collection,
				field: hookAdjustedField.field
			}, {
				emitEvents: false,
				bypassEmitAction: holdActionEvent
			});
			else await this.itemsService.createOne({
				...hookAdjustedField.meta,
				collection,
				field: hookAdjustedField.field
			}, {
				emitEvents: false,
				bypassEmitAction: holdActionEvent
			});
			const actionEvent = {
				event: "fields.update",
				meta: {
					payload: hookAdjustedField,
					keys: [hookAdjustedField.field],
					collection
				},
				context: {
					database: database_default(),
					schema: this.schema,
					accountability: this.accountability
				}
			};
			if (opts?.bypassEmitAction) opts.bypassEmitAction(actionEvent);
			else nestedActionEvents.push(actionEvent);
			return field.field;
		} catch (mutationError) {
			mutationFailed = true;
			throw mutationError;
		} finally {
			await this.clearCachesThenFireNestedActions(nestedActionEvents, mutationFailed, opts, runPostColumnChange);
		}
	}
	async updateFields(collection, fields, opts) {
		const nestedActionEvents = [];
		let mutationFailed = false;
		try {
			const fieldNames = [];
			for (const field of fields) fieldNames.push(await this.updateField(collection, field, {
				autoPurgeCache: false,
				autoPurgeSystemCache: false,
				bypassEmitAction: (params) => nestedActionEvents.push(params)
			}));
			return fieldNames;
		} catch (mutationError) {
			mutationFailed = true;
			throw mutationError;
		} finally {
			await this.clearCachesThenFireNestedActions(nestedActionEvents, mutationFailed, opts);
		}
	}
	async deleteField(collection, field, opts) {
		if (this.accountability && this.accountability.admin !== true) throw new ForbiddenError({ reason: `'${this.accountability.user}' does not have the permission to delete the field '${field}' in '${collection}'` });
		const runPostColumnChange = await this.helpers.schema.preColumnChange();
		const nestedActionEvents = [];
		let mutationFailed = false;
		try {
			if (opts?.emitEvents !== false) await emitter_default.emitFilter("fields.delete", [field], { collection }, {
				database: this.knex,
				schema: this.schema,
				accountability: this.accountability
			});
			await transactionHoldingActions(this.knex, nestedActionEvents, async (trx) => {
				const relations = getRelations(this.schema.relations, collection, field);
				const relationsService = new RelationsService({
					knex: trx,
					accountability: this.accountability,
					schema: this.schema
				});
				for (const relation of relations) {
					const isM2O = relation.collection === collection && relation.field === field;
					if (isM2O) await relationsService.deleteOne(collection, field, {
						autoPurgeSystemCache: false,
						bypassEmitAction: (params) => opts?.bypassEmitAction ? opts.bypassEmitAction(params) : nestedActionEvents.push(params)
					});
					if (!isM2O && relation.meta?.one_field) await trx("directus_relations").update({ one_field: null }).where({
						many_collection: relation.collection,
						many_field: relation.field
					});
				}
				if (this.schema.collections[collection] && field in this.schema.collections[collection].fields && this.schema.collections[collection].fields[field].alias === false) await trx.schema.table(collection, (table) => {
					table.dropColumn(field);
				});
				const { collectionRelationTree, fieldToCollectionList } = await buildCollectionAndFieldRelations(this.schema.relations);
				const collectionRelationList = getCollectionRelationList(collection, collectionRelationTree);
				const collectionMetaQuery = trx.queryBuilder().select("collection", "archive_field", "sort_field", "item_duplication_fields").from("directus_collections").where({ collection });
				if (collectionRelationList.size !== 0) collectionMetaQuery.orWhere(function() {
					this.whereIn("collection", Array.from(collectionRelationList)).whereNotNull("item_duplication_fields");
				});
				const collectionMetaUpdates = getCollectionMetaUpdates(collection, field, await collectionMetaQuery, this.schema.collections, fieldToCollectionList);
				for (const meta of collectionMetaUpdates) await trx("directus_collections").update(meta.updates).where({ collection: meta.collection });
				const metaRow = await trx.select("collection", "field").from("directus_fields").where({
					collection,
					field
				}).first();
				if (metaRow) await trx("directus_fields").update({ group: null }).where({
					group: metaRow.field,
					collection: metaRow.collection
				});
				await new ItemsService("directus_fields", {
					knex: trx,
					accountability: this.accountability,
					schema: this.schema
				}).deleteByQuery({ filter: {
					collection: { _eq: collection },
					field: { _eq: field }
				} }, {
					emitEvents: false,
					bypassEmitAction: holdActionEventIn(nestedActionEvents, opts)
				});
			});
			const actionEvent = {
				event: "fields.delete",
				meta: {
					payload: [field],
					collection
				},
				context: {
					database: this.knex,
					schema: this.schema,
					accountability: this.accountability
				}
			};
			if (opts?.bypassEmitAction) opts.bypassEmitAction(actionEvent);
			else nestedActionEvents.push(actionEvent);
		} catch (mutationError) {
			mutationFailed = true;
			throw mutationError;
		} finally {
			await this.clearCachesThenFireNestedActions(nestedActionEvents, mutationFailed, opts, runPostColumnChange);
		}
	}
	/**
	* A relational alias no relation names is read as a column, and the read
	* then fails on a column the table does not hold.
	*/
	async refuseUnnamedRelationalAlias(knex, collection, fieldName, fieldSpecial) {
		const relationalSpecial = findRelationalSpecial(fieldSpecial);
		if (relationalSpecial === void 0) return;
		if (await knex.select("id").from("directus_relations").where({
			one_collection: collection,
			one_field: fieldName
		}).first() === void 0) throw new InvalidPayloadError({ reason: unnamedRelationalAliasReason(collection, fieldName, relationalSpecial) });
	}
	addColumnToTable(table, collection, field, existing = null) {
		let column;
		if (field.type === "alias" || field.type === "unknown") return;
		if (field.schema?.has_auto_increment) if (field.type === "bigInteger") column = table.bigIncrements(field.field);
		else column = table.increments(field.field);
		else if (field.type === "string") column = table.string(field.field, field.schema?.max_length ?? existing?.max_length ?? void 0);
		else if (["float", "decimal"].includes(field.type)) column = table[field.type](field.field, field.schema?.numeric_precision ?? existing?.numeric_precision ?? DEFAULT_NUMERIC_PRECISION, field.schema?.numeric_scale ?? existing?.numeric_scale ?? DEFAULT_NUMERIC_SCALE);
		else if (field.type === "csv") column = table.text(field.field);
		else if (field.type === "hash") column = table.string(field.field, 255);
		else if (field.type === "dateTime") column = table.dateTime(field.field, { useTz: false });
		else if (field.type === "timestamp") column = table.timestamp(field.field, { useTz: true });
		else if (field.type.startsWith("geometry")) column = this.helpers.st.createColumn(table, field);
		else if (KNEX_TYPES.includes(field.type)) column = table[field.type](field.field);
		else throw new InvalidPayloadError({ reason: `Illegal type passed: "${field.type}"` });
		/**
		* The column nullability must be set on every alter or it will be dropped
		* This is due to column.alter() not being incremental per https://knexjs.org/guide/schema-builder.html#alter
		*/
		this.helpers.schema.setNullable(column, field, existing);
		/**
		* The default value must be set on every alter or it will be dropped
		* This is due to column.alter() not being incremental per https://knexjs.org/guide/schema-builder.html#alter
		*/
		const defaultValue = field.schema?.default_value !== void 0 ? field.schema?.default_value : existing?.default_value;
		if (defaultValue !== void 0) {
			const newDefaultValueIsString = typeof defaultValue === "string";
			const newDefaultIsSetToCurrentTime = newDefaultValueIsString && defaultValue.toLowerCase() === "now()" || newDefaultValueIsString && defaultValue === "CURRENT_TIMESTAMP";
			const newDefaultIsAFunction = newDefaultValueIsString && ALLOWED_DB_DEFAULT_FUNCTIONS.includes(defaultValue);
			const newDefaultIsTimestampWithPrecision = newDefaultValueIsString && defaultValue.includes("CURRENT_TIMESTAMP(") && defaultValue.includes(")");
			if (newDefaultIsSetToCurrentTime) column.defaultTo(this.knex.fn.now());
			else if (newDefaultIsTimestampWithPrecision) {
				const timestampPrecision = Number(matchBetweenParens(defaultValue)?.[1]);
				if (Number.isNaN(timestampPrecision)) throw new InvalidPayloadError({ reason: `Default ${JSON.stringify(defaultValue)} holds no precision` });
				column.defaultTo(this.knex.fn.now(timestampPrecision));
			} else if (newDefaultIsAFunction) column.defaultTo(this.knex.raw(defaultValue));
			else column.defaultTo(defaultValue);
		}
		if (field.schema?.is_primary_key) column.primary().notNullable();
		else if (!existing?.is_primary_key) {
			if (field.schema?.is_unique === true) {
				if (!existing || existing.is_unique === false) column.unique({ indexName: this.helpers.schema.generateIndexName("unique", collection, field.field) });
			}
			if (field.schema?.is_indexed === true) {
				if (!existing || existing.is_indexed === false) column.index(this.helpers.schema.generateIndexName("index", collection, field.field));
			}
		}
		if (existing) column.alter();
	}
	async clearCachesThenFireNestedActions(nestedActionEvents, mutationFailed, opts, runPostColumnChange = false) {
		await clearCachesThenFireActions(async () => {
			if (runPostColumnChange) await this.helpers.schema.postColumnChange();
			if (shouldClearCache(this.cache, opts)) await flushResponseCache(this.cache);
			if (opts?.autoPurgeSystemCache !== false) await clearSystemCache({ autoPurgeCache: opts?.autoPurgeCache });
		}, () => fireNestedActionEvents(nestedActionEvents, opts), mutationFailed);
	}
};

//#endregion
export { FieldsService };