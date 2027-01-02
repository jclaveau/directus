import { assign, chunk, clone, cloneDeep, isEqual, isNil, isPlainObject, omit, pick, without } from "../utils/lodash-es-used.js";
import { useLogger } from "../logger/index.js";
import { takenOverScopedCacheKey } from "../scoped-cache/pins.js";
import { createScopedCacheHookDeclarations } from "../scoped-cache/hook-declarations.js";
import { foldScopedCacheEpochsFromHookDeclarations, readScopedCacheEpochs } from "../scoped-cache/fill-guard.js";
import { scopedCacheMutatedFingerprints, scopedCacheUpdatedRows, scopedCacheWrittenRows } from "../scoped-cache/mutated-rows.js";
import { stripScopedCacheOwnershipInjections, withScopedCacheOwnershipInjections } from "../scoped-cache/ownership-injection.js";
import { isUniqueViolation } from "../database/errors/dialects/postgres.js";
import { transaction } from "../utils/transaction.js";
import { getDatabaseForAccountability } from "../database/connections.js";
import { getHelpers } from "../database/helpers/index.js";
import database_default, { getDatabaseClient } from "../database/index.js";
import emitter_default from "../emitter.js";
import { scopedCacheCollectionsChangedByOnDelete } from "../scoped-cache/purge.js";
import { ItemScopedCacheService } from "../scoped-cache/item-scoped-cache-service.js";
import "../scoped-cache/index.js";
import { getCache } from "../cache.js";
import { readMeta, withMeta } from "../utils/read-meta.js";
import { processAst } from "../permissions/modules/process-ast/process-ast.js";
import { validateAccess } from "../permissions/modules/validate-access/validate-access.js";
import { flushResponseCacheAfterCommit } from "../utils/clear-caches-after-commit.js";
import { translateDatabaseError } from "../database/errors/translate.js";
import { getAstFromQuery } from "../database/get-ast-from-query/get-ast-from-query.js";
import { isMissingPrimaryKey, isPrimaryKey } from "../utils/is-primary-key.js";
import { primaryKeyNameOf } from "../utils/primary-key-name.js";
import { resolveMutationBatching } from "../utils/resolve-mutation-batching.js";
import { validateKeys } from "../utils/validate-keys.js";
import { PayloadService } from "./payload.js";
import { runAst } from "../database/run-ast/run-ast.js";
import { processPayload } from "../permissions/modules/process-payload/process-payload.js";
import { shouldClearCache } from "../utils/should-clear-cache.js";
import { transactionHoldingActions } from "../utils/transaction-holding-actions.js";
import { validateUserCountIntegrity } from "../utils/validate-user-count-integrity.js";
import { useEnv } from "@directus/env";
import { ErrorCode, ForbiddenError, InvalidPayloadError, ItemNotFoundError, isDirectusError } from "@directus/errors";
import { UserIntegrityCheckFlag } from "@directus/types";
import { oneLine } from "@directus/utils";
import { ALTERATIONS_KEYS, Action } from "@directus/constants";
import { isSystemCollection } from "@directus/system-data";

//#region src/services/items.ts
const env = useEnv();
const UPSERT_PROBE_CHUNK_SIZE = 1e4;
const POSTGRES_BIND_PARAMETER_LIMIT = 65535;
const NAMED_CYCLE_KEYS = 10;
function bindParameterCountOf(insertRows) {
	return insertRows.reduce((parameterCount, insertRow) => {
		return parameterCount + Object.values(insertRow).filter((rowValue) => rowValue !== void 0).length;
	}, 0);
}
/**
* Emit a mutation's action events in parallel. This fork awaits them by default so a
* mutation read-back sees rows its action hooks create (e.g. the notifying fan-out).
* Pass `awaitActionHooks: false` for the historical fire-and-forget behaviour.
*/
async function emitActionEvents(actionEvents, opts) {
	const emitting = Promise.all(actionEvents.map((actionEvent) => opts.bypassEmitAction ? opts.bypassEmitAction(actionEvent) : emitter_default.emitAction(actionEvent.event, actionEvent.meta, actionEvent.context)));
	if (opts.awaitActionHooks !== false) await emitting;
	else emitting.catch(() => {});
}
/**
* Whether a list holds nothing but its entries, with no hole among them. A hook
* written for one payload sets `payload.field = x` on the list itself, where no
* write ever reads it, and `every` skips a hole.
*/
function carriesOnlyIndices(answeredList) {
	for (let index = 0; index < answeredList.length; index++) if (!(index in answeredList)) return false;
	return Object.keys(answeredList).length === answeredList.length;
}
/**
* The list a grouped filter receives, refusing any touch of one of its
* collection's fields: a hook written for one payload deletes or checks a field
* on the list itself, where the write never reads it, and would let the write
* through unchecked.
*/
function refuseFieldAccess(answeredList, fieldNames, createRefusal) {
	const refusedNames = new Set(fieldNames.filter((fieldName) => {
		return !/^\d+$/.test(fieldName) && !(fieldName in answeredList) && fieldName !== "then" && fieldName !== "toJSON";
	}));
	function guardProperty(property) {
		if (typeof property === "string" && refusedNames.has(property)) throw createRefusal();
	}
	return new Proxy(answeredList, {
		get(target, property, receiver) {
			guardProperty(property);
			return Reflect.get(target, property, receiver);
		},
		has(target, property) {
			guardProperty(property);
			return Reflect.has(target, property);
		},
		set(target, property, value, receiver) {
			guardProperty(property);
			return Reflect.set(target, property, value, receiver);
		},
		deleteProperty(target, property) {
			guardProperty(property);
			return Reflect.deleteProperty(target, property);
		},
		defineProperty(target, property, descriptor) {
			guardProperty(property);
			return Reflect.defineProperty(target, property, descriptor);
		}
	});
}
/**
* Whether a grouped `items.create` filter answered one entry per row it received,
* each a `CreateEntry` or `null`, a `sameRowAs` pointing at an earlier position.
*/
function isCreateEntryList(entriesAfterHooks, rowCount) {
	if (!Array.isArray(entriesAfterHooks) || entriesAfterHooks.length !== rowCount) return false;
	if (!carriesOnlyIndices(entriesAfterHooks)) return false;
	return entriesAfterHooks.every((entry, index) => {
		if (entry === null) return true;
		if (!isPlainObject(entry) || Object.keys(entry).length !== 1) return false;
		if ("data" in entry) return isPlainObject(entry.data);
		if ("key" in entry) return isPrimaryKey(entry.key);
		return "sameRowAs" in entry && Number.isInteger(entry.sameRowAs) && entry.sameRowAs >= 0 && entry.sameRowAs < index;
	});
}
function isUpdateGroup(entry) {
	return isPlainObject(entry) && isPlainObject(entry.data) && Array.isArray(entry.keys);
}
/**
* A row a filter hook wrote itself, answered with its key as `{ key }`. Directus
* writes nothing for it, so it skips the access check, the revision and activity,
* the action event, the action flows and the websocket messages; the mutation
* returns its key. A created row a hook answers with a key skips the same.
*/
function isTakenOverRow(entry) {
	return isPlainObject(entry) && Object.keys(entry).length === 1 && isPrimaryKey(entry.key);
}
const BATCH_TEXT_FIELD_TYPES = new Set([
	"csv",
	"hash",
	"string",
	"text",
	"uuid"
]);
/**
* Merge each group into the one before it when both carry the same change, so one
* statement writes rows sent side by side. Rows apart are never merged: a row in
* between may take a value the earlier row frees, or free one the later row takes,
* so the rows are written in the order the caller sent them.
*
* A group writing a nested item creates it once per group and walks its O2M rows
* per group, so it never merges: two groups merged would create one related item
* where the caller asked for two.
*
* TODO(#606): merge them when their nested items share an identity, once #337
* brings the by-unique-identity dedup to the fork.
*/
function mergeUpdateGroups(candidateGroups, writesNestedItems, keyNameOf) {
	const mergedGroups = [];
	let lastSerializedData = null;
	let lastKeyNames = /* @__PURE__ */ new Set();
	for (const candidateGroup of candidateGroups) {
		const serializedData = JSON.stringify(candidateGroup.data, (_field, value) => {
			return typeof value === "bigint" ? value.toString() : value;
		});
		const lastGroup = mergedGroups.at(-1);
		if (lastGroup === void 0 || writesNestedItems(candidateGroup.data) || serializedData !== lastSerializedData || !isEqual(lastGroup.data, candidateGroup.data)) {
			mergedGroups.push({
				data: candidateGroup.data,
				keys: []
			});
			lastSerializedData = serializedData;
			lastKeyNames = /* @__PURE__ */ new Set();
		}
		const targetGroup = mergedGroups.at(-1);
		for (const key of candidateGroup.keys) if (!lastKeyNames.has(keyNameOf(key))) {
			lastKeyNames.add(keyNameOf(key));
			targetGroup.keys.push(key);
		}
	}
	return mergedGroups;
}
var ItemsService = class ItemsService {
	collection;
	knex;
	accountability;
	eventScope;
	schema;
	cache;
	nested;
	scopedCache;
	constructor(collection, options) {
		this.collection = collection;
		this.knex = options.knex || getDatabaseForAccountability(options.accountability);
		this.accountability = options.accountability || null;
		this.eventScope = isSystemCollection(this.collection) ? this.collection.substring(9) : "items";
		this.schema = options.schema;
		this.cache = getCache().cache;
		this.nested = options.nested ?? [];
		this.scopedCache = new ItemScopedCacheService(this.collection, this.schema, this.knex, this.cache, this.accountability);
		return this;
	}
	/**
	* Create a fork of the current service, allowing instantiation with different options.
	*/
	fork(options) {
		const Service = this.constructor;
		const isItemsService = Service.length === 2;
		const newOptions = {
			knex: this.knex,
			accountability: this.accountability,
			schema: this.schema,
			nested: this.nested,
			...options
		};
		if (isItemsService) return new ItemsService(this.collection, newOptions);
		return new Service(newOptions);
	}
	createMutationTracker(initialCount = 0) {
		const maxCount = Number(env["MAX_BATCH_MUTATION"]);
		let mutationCount = initialCount;
		return {
			trackMutations(count) {
				mutationCount += count;
				if (mutationCount > maxCount) throw new InvalidPayloadError({ reason: `Exceeded max batch mutation limit of ${maxCount}` });
			},
			getCount() {
				return mutationCount;
			},
			snapshot() {
				const savedCount = mutationCount;
				return () => {
					mutationCount = savedCount;
				};
			}
		};
	}
	async getKeysByQuery(query, opts) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const readQuery = cloneDeep(query);
		readQuery.fields = [primaryKeyField];
		return (await new ItemsService(this.collection, {
			knex: this.knex,
			schema: this.schema
		}).readByQuery(readQuery, {
			...opts,
			skipScopedCacheEpochs: true
		})).map((item) => item[primaryKeyField]).filter((pk) => pk);
	}
	async createOne(data, opts = {}) {
		const [primaryKey] = await this.createMany([data], opts);
		return primaryKey ?? null;
	}
	async createMany(data, opts = {}) {
		if (!opts.mutationTracker) opts.mutationTracker = this.createMutationTracker();
		if (data.length === 0) return [];
		const untrackRows = opts.mutationTracker.snapshot();
		if (!opts.bypassLimits) opts.mutationTracker.trackMutations(data.length);
		const batchRowNames = data.length > 1 ? this.batchRowNamesOf(data, false) : [];
		const writesRowByRow = resolveMutationBatching(opts) === "disableBatching" && data.length > 1 || batchRowNames.flat().some((rowName) => rowName.byNestedRecord);
		const writeGroups = this.writeGroupsOf(batchRowNames);
		const writeOrder = writesRowByRow ? this.rowByRowWriteOrderOf(data, writeGroups) : writeGroups.flat();
		if (writeOrder.some((rowIndex, writeIndex) => rowIndex !== writeIndex)) {
			untrackRows();
			const writtenKeys = await ItemsService.prototype.createMany.call(this, writeOrder.map((rowIndex) => data[rowIndex]), opts);
			const keys = new Array(data.length);
			for (const [writeIndex, rowIndex] of writeOrder.entries()) keys[rowIndex] = writtenKeys[writeIndex];
			return keys;
		}
		if (writesRowByRow) {
			untrackRows();
			return await this.createRowByRow(data, opts, opts.mutationTracker);
		}
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const fields = Object.keys(this.schema.collections[this.collection].fields);
		const aliases = Object.values(this.schema.collections[this.collection].fields).filter((field) => field.alias === true).map((field) => field.field);
		const pkField = this.schema.collections[this.collection].fields[primaryKeyField];
		const resetsAutoIncrementSequence = pkField !== void 0 && !opts.bypassAutoIncrementSequenceReset && ["integer", "bigInteger"].includes(pkField.type) && pkField.defaultValue === "AUTO_INCREMENT";
		const results = new Array(data.length);
		const createEvent = this.eventScope === "items" ? ["items.create", `${this.collection}.items.create`] : `${this.eventScope}.create`;
		const scopedCacheHookDeclarations = opts.scopedCacheHookDeclarations ?? createScopedCacheHookDeclarations(this.schema);
		const declaredPurgesAtStart = scopedCacheHookDeclarations.purgeFingerprints.length;
		let attemptTakenOverKeys = [];
		const { nestedActionEvents, actionPayloads, takenOverRowKeys } = await transaction(this.knex, async (trx) => {
			const nestedActionEvents$1 = [];
			const takenOverRowKeys$1 = [];
			attemptTakenOverKeys = takenOverRowKeys$1;
			let userIntegrityCheckFlags = opts.userIntegrityCheckFlags ?? UserIntegrityCheckFlag.None;
			let autoIncrementSequenceNeedsToBeReset = false;
			const prepared = [];
			const presetRows = [];
			const sameRowPositions = [];
			const filterContext = {
				transaction: trx,
				database: trx,
				schema: this.schema,
				accountability: this.accountability,
				scopedCache: scopedCacheHookDeclarations.purgeHandleFor(this.collection)
			};
			const entries = data.map((row) => {
				return { data: cloneDeep(row) };
			});
			const createEntryListRefusal = () => {
				return new InvalidPayloadError({ reason: oneLine`
						A "${this.eventScope}.create" filter hook must return one
						{ data } | { key } | { sameRowAs } | null per row it received, a
						sameRowAs pointing at an earlier row; a hook that handles one row
						maps them with mapCreateRows
					` });
			};
			const guardedEntries = refuseFieldAccess(entries, Object.keys(this.schema.collections[this.collection].fields), createEntryListRefusal);
			const answeredEntries = opts.emitEvents !== false ? await emitter_default.emitFilter(createEvent, guardedEntries, { collection: this.collection }, filterContext) : entries;
			const entriesAfterHooks = answeredEntries === guardedEntries ? entries : answeredEntries;
			const createEntries = entriesAfterHooks === null ? data.map(() => null) : entriesAfterHooks;
			if (!isCreateEntryList(createEntries, data.length)) throw createEntryListRefusal();
			if (opts.refuseChildJoiningSeveralRows) this.refuseChildJoiningSeveralRows(createEntries.flatMap((entry, index) => {
				return entry !== null && "data" in entry ? [{
					keys: [index],
					data: entry.data
				}] : [];
			}));
			this.refuseSameRowNamingAnotherKey(createEntries, data, primaryKeyField);
			for (const [index, entry] of createEntries.entries()) {
				if (entry !== null && "sameRowAs" in entry) {
					sameRowPositions.push({
						index,
						sameRowAs: entry.sameRowAs
					});
					continue;
				}
				let payloadAfterHooks = null;
				if (entry !== null && "key" in entry) payloadAfterHooks = entry.key;
				else if (entry !== null) payloadAfterHooks = entry.data;
				if (typeof payloadAfterHooks === "string" || typeof payloadAfterHooks === "number") {
					validateKeys(this.schema, this.collection, primaryKeyField, payloadAfterHooks);
					scopedCacheHookDeclarations.takenOverKeys.add(takenOverScopedCacheKey(this.collection, payloadAfterHooks));
					results[index] = payloadAfterHooks;
					takenOverRowKeys$1.push(payloadAfterHooks);
					continue;
				}
				if (payloadAfterHooks === null) {
					if (!opts.allowFilterCancel) throw new InvalidPayloadError({ reason: `A filter hook cancelled the creation, but this operation requires a created item` });
					results[index] = null;
					continue;
				}
				const payloadWithPresets = this.accountability ? await processPayload({
					accountability: this.accountability,
					action: "create",
					collection: this.collection,
					payload: payloadAfterHooks,
					nested: this.nested
				}, {
					knex: trx,
					schema: this.schema
				}) : payloadAfterHooks;
				presetRows.push({
					index,
					payloadAfterHooks,
					payloadWithPresets
				});
			}
			if (presetRows.length > 0 && opts.preMutationError) throw opts.preMutationError;
			const payloadService = new PayloadService(this.collection, {
				accountability: this.accountability,
				knex: trx,
				schema: this.schema,
				nested: this.nested
			});
			const nestedRecords = await payloadService.processM2OAndA2O(presetRows.map((row) => row.payloadWithPresets), opts);
			userIntegrityCheckFlags |= nestedRecords.userIntegrityCheckFlags;
			for (const nestedActionEvent of nestedRecords.nestedActionEvents) nestedActionEvents$1.push(nestedActionEvent);
			for (const [rowIndex, presetRow] of presetRows.entries()) {
				const { index, payloadAfterHooks, payloadWithPresets } = presetRow;
				const actionHookPayload = payloadWithPresets;
				const payloadWithA2O = nestedRecords.payloads[rowIndex];
				const payloadWithoutAliases = pick(payloadWithA2O, without(fields, ...aliases));
				const payloadWithTypeCasting = await payloadService.processValues("create", payloadWithoutAliases);
				const nestedRowFields = this.schema.relations.filter((relation) => relation.collection === this.collection).map((relation) => relation.field).filter((field) => field in payloadAfterHooks);
				const revisionPayload = {
					...payloadAfterHooks,
					...pick(payloadWithA2O, nestedRowFields)
				};
				const primaryKey = payloadWithTypeCasting[primaryKeyField];
				if (primaryKey === "") throw new InvalidPayloadError({ reason: `Primary key of ${this.collection} can't be empty` });
				if (!isMissingPrimaryKey(primaryKey)) validateKeys(this.schema, this.collection, primaryKeyField, primaryKey);
				if (primaryKey && resetsAutoIncrementSequence) autoIncrementSequenceNeedsToBeReset = true;
				prepared.push({
					index,
					actionHookPayload,
					payloadAfterHooks,
					payloadWithPresets,
					payloadWithoutAliases,
					revisionPayload,
					primaryKey,
					revisionsM2OAndA2O: nestedRecords.revisionsByParent[rowIndex],
					payloadService
				});
			}
			await this.validateRowsToCreate(prepared.map((preparedRow) => {
				return preparedRow.payloadWithPresets;
			}), trx);
			if (autoIncrementSequenceNeedsToBeReset) {
				const providedPrimaryKeys = prepared.filter((p) => !isMissingPrimaryKey(p.primaryKey)).map((p) => Number(p.primaryKey)).filter((key) => Number.isFinite(key));
				if (providedPrimaryKeys.length < prepared.length) await getHelpers(trx).sequence.raiseAutoIncrementSequence(this.collection, primaryKeyField, Math.max(...providedPrimaryKeys));
			}
			const useBatchInsert = prepared.length > 1 && await getHelpers(trx).capabilities.preservesInsertOrderInReturning();
			let insertingRowInput = {};
			try {
				if (useBatchInsert) {
					const chunkSize = env["DB_BATCH_INSERT_CHUNK_SIZE"] ?? 1e3;
					if (!(chunkSize >= 1)) throw new Error(`DB_BATCH_INSERT_CHUNK_SIZE is ${JSON.stringify(chunkSize)}, it must be 1 or more`);
					const rowsToInsert = getHelpers(trx).capabilities.padRowsForBatchInsert(prepared.map((p) => p.payloadWithoutAliases), {
						fields: this.schema.collections[this.collection].fields,
						primaryKeyField
					});
					const writeGroupOfRow = new Map(writeGroups.flatMap((writeGroup) => {
						return writeGroup.map((rowIndex) => [rowIndex, writeGroup]);
					}));
					const insertChunks = [];
					let previousWriteGroup;
					let lastChunkRowCount = 0;
					for (const [rowPosition, preparedRow] of prepared.entries()) {
						const rowToInsert = rowsToInsert[rowPosition];
						const writeGroup = writeGroupOfRow.get(preparedRow.index);
						const lastChunk = insertChunks.at(-1);
						if (lastChunk !== void 0 && writeGroup !== void 0 && writeGroup === previousWriteGroup) {
							lastChunk.at(-1).push(rowToInsert);
							lastChunkRowCount++;
						} else if (lastChunk !== void 0 && lastChunkRowCount + (writeGroup?.length ?? 1) <= chunkSize) {
							lastChunk.push([rowToInsert]);
							lastChunkRowCount++;
						} else {
							insertChunks.push([[rowToInsert]]);
							lastChunkRowCount = 1;
						}
						previousWriteGroup = writeGroup;
					}
					const insertedRows = [];
					for (const insertChunk of insertChunks) {
						const chunkParameterCount = bindParameterCountOf(insertChunk.flat());
						if (getDatabaseClient(trx) === "postgres" && chunkParameterCount > POSTGRES_BIND_PARAMETER_LIMIT) {
							const overflowingCycle = insertChunk.find((groupRows) => {
								return bindParameterCountOf(groupRows) > POSTGRES_BIND_PARAMETER_LIMIT;
							});
							throw new InvalidPayloadError({ reason: overflowingCycle === void 0 ? `Inserting ${JSON.stringify(insertChunk.flat().length)} rows in one statement takes ${JSON.stringify(chunkParameterCount)} bind parameters, past the ${JSON.stringify(POSTGRES_BIND_PARAMETER_LIMIT)} of Postgres; send fewer rows or lower DB_BATCH_INSERT_CHUNK_SIZE` : `Rows ${overflowingCycle.slice(0, NAMED_CYCLE_KEYS).map((cycleRow) => JSON.stringify(cycleRow[primaryKeyField])).join(", ")} and ${JSON.stringify(overflowingCycle.length - NAMED_CYCLE_KEYS)} more name each other in a cycle, so they are inserted in one statement, whose ${JSON.stringify(chunkParameterCount)} bind parameters pass the ${JSON.stringify(POSTGRES_BIND_PARAMETER_LIMIT)} of Postgres` });
						}
						insertedRows.push(...await trx(this.collection).insert(insertChunk.flat()).returning(primaryKeyField));
					}
					if (insertedRows.length !== prepared.length) throw new Error(`The insert returned ${JSON.stringify(insertedRows.length)} rows but expected ${JSON.stringify(prepared.length)}`);
					for (let i = 0; i < prepared.length; i++) {
						const row = insertedRows[i];
						const p = prepared[i];
						const returnedKey = typeof row === "object" && row !== null ? row[primaryKeyField] : row;
						if (pkField?.type === "uuid") p.primaryKey = getHelpers(trx).schema.formatUUID(p.primaryKey ?? returnedKey);
						else p.primaryKey = p.primaryKey ?? returnedKey;
						p.actionHookPayload[primaryKeyField] = p.primaryKey;
					}
				} else for (const p of prepared) {
					insertingRowInput = p.payloadWithoutAliases;
					const result = await trx.insert(p.payloadWithoutAliases).into(this.collection).returning(primaryKeyField).then((rows) => rows[0]);
					const returnedKey = typeof result === "object" && result !== null ? result[primaryKeyField] : result;
					if (pkField?.type === "uuid") p.primaryKey = getHelpers(trx).schema.formatUUID(p.primaryKey ?? returnedKey);
					else p.primaryKey = p.primaryKey ?? returnedKey;
					if (isMissingPrimaryKey(p.primaryKey)) p.primaryKey = (await trx.max(primaryKeyField, { as: "id" }).from(this.collection).first())?.id;
					p.actionHookPayload[primaryKeyField] = p.primaryKey;
				}
			} catch (err) {
				const dbError = await translateDatabaseError(err, insertingRowInput, this.knex, {
					collection: this.collection,
					operation: "create"
				});
				if (isDirectusError(dbError, ErrorCode.RecordNotUnique) && dbError.extensions.primaryKey) {
					dbError.extensions.field = pkField?.field ?? null;
					delete dbError.extensions.primaryKey;
				}
				throw dbError;
			}
			const parentRows = prepared.map((p) => {
				return {
					data: p.payloadWithPresets,
					key: p.primaryKey
				};
			});
			const { revisionsByParent: revisionsO2MByParent, nestedActionEvents: nestedActionEventsO2M, userIntegrityCheckFlags: userIntegrityCheckFlagsO2M } = await new PayloadService(this.collection, {
				accountability: this.accountability,
				knex: trx,
				schema: this.schema,
				nested: this.nested
			}).processO2M(parentRows, opts, parentRows.map(({ key }) => key));
			const postPrepared = prepared.map((p, index) => {
				return {
					...p,
					primaryKey: parentRows[index].key,
					revisionsO2M: revisionsO2MByParent[index]
				};
			});
			userIntegrityCheckFlags |= userIntegrityCheckFlagsO2M;
			nestedActionEvents$1.push(...nestedActionEventsO2M);
			if (userIntegrityCheckFlags) if (opts.onRequireUserIntegrityCheck) opts.onRequireUserIntegrityCheck(userIntegrityCheckFlags);
			else await validateUserCountIntegrity({
				flags: userIntegrityCheckFlags,
				knex: trx
			});
			if (this.accountability && this.schema.collections[this.collection].accountability !== null) {
				const { ActivityService } = await import("./activity.js");
				const { RevisionsService } = await import("./revisions.js");
				const activityService = new ActivityService({
					knex: trx,
					schema: this.schema
				});
				const holdActionEvent = (actionEvent) => {
					nestedActionEvents$1.push(actionEvent);
				};
				const activityIds = await activityService.createMany(postPrepared.map((p) => ({
					action: Action.CREATE,
					user: this.accountability.user,
					collection: this.collection,
					ip: this.accountability.ip,
					user_agent: this.accountability.userAgent,
					origin: this.accountability.origin,
					item: p.primaryKey
				})), { bypassEmitAction: holdActionEvent });
				if (this.schema.collections[this.collection].accountability === "all") {
					const revisionsService = new RevisionsService({
						knex: trx,
						schema: this.schema
					});
					const revisionInputs = await Promise.all(postPrepared.map(async (p, index) => {
						const revisionPayload = await p.payloadService.prepareDelta(p.revisionPayload);
						return {
							activity: activityIds[index],
							collection: this.collection,
							item: p.primaryKey,
							data: revisionPayload,
							delta: revisionPayload
						};
					}));
					const revisionIds = await revisionsService.createMany(revisionInputs, { bypassEmitAction: holdActionEvent });
					const parentLinkGroups = [];
					for (let i = 0; i < postPrepared.length; i++) {
						const p = postPrepared[i];
						const revisionId = revisionIds[i];
						const childrenRevisions = [...p.revisionsM2OAndA2O, ...p.revisionsO2M];
						if (childrenRevisions.length > 0) parentLinkGroups.push({
							data: { parent: revisionId },
							keys: childrenRevisions
						});
						if (opts.onRevisionCreate) opts.onRevisionCreate(revisionId, p.primaryKey);
					}
					if (parentLinkGroups.length > 0) await revisionsService.updateGroups(parentLinkGroups, { bypassEmitAction: holdActionEvent });
				}
			}
			if (autoIncrementSequenceNeedsToBeReset) await getHelpers(trx).sequence.resetAutoIncrementSequence(this.collection, primaryKeyField);
			for (const p of postPrepared) results[p.index] = p.primaryKey;
			for (const { index, sameRowAs } of sameRowPositions) results[index] = results[sameRowAs];
			if (opts.emitEvents !== false && postPrepared.length > 0) await this.emitWrittenEvent("created", postPrepared.map((p) => p.actionHookPayload), postPrepared.map((p) => p.primaryKey), trx, scopedCacheHookDeclarations);
			return {
				nestedActionEvents: nestedActionEvents$1,
				actionPayloads: postPrepared.map((p) => ({
					primaryKey: p.primaryKey,
					actionHookPayload: p.actionHookPayload
				})),
				takenOverRowKeys: takenOverRowKeys$1
			};
		}, opts.mutationTracker.snapshot()).catch(async (error) => {
			if (!shouldClearCache(this.cache, opts, this.collection)) throw error;
			if (this.knex.isTransaction) {
				await this.scopedCache.purge(null, scopedCacheHookDeclarations, [], { includeBareFingerprint: opts.purgeBareFingerprint !== false });
				await this.purgeHookWrittenScopedCache(attemptTakenOverKeys, scopedCacheHookDeclarations, opts);
			} else await this.purgeCreatedScopedCache([...new Set(attemptTakenOverKeys)], attemptTakenOverKeys, scopedCacheHookDeclarations, declaredPurgesAtStart, opts);
			throw error;
		});
		if (shouldClearCache(this.cache, opts, this.collection)) {
			const liveKeys = [...new Set(results.filter((key) => key !== null))];
			await this.purgeCreatedScopedCache(liveKeys, takenOverRowKeys, scopedCacheHookDeclarations, declaredPurgesAtStart, opts);
		}
		if (opts.emitEvents !== false && actionPayloads.length > 0) {
			const actionContext = {
				database: database_default(),
				schema: this.schema,
				accountability: this.accountability
			};
			await emitActionEvents([{
				event: createEvent,
				meta: {
					payload: actionPayloads.map(({ actionHookPayload }) => {
						return actionHookPayload;
					}),
					keys: actionPayloads.map(({ primaryKey }) => primaryKey),
					collection: this.collection
				},
				context: actionContext
			}, ...nestedActionEvents], opts);
		} else await emitActionEvents(nestedActionEvents, opts);
		return results;
	}
	/**
	* Per row, the rows of the batch it names by the key they provide: through
	* its own M2O or A2O, or through a record it nests at any depth, naming
	* that row or carrying its key. A batch writes every nested M2O and A2O
	* record before its rows, so a nested record's name sends the batch row by
	* row, after the rows it names. A row's own O2M records are written after
	* every row of a batch, or right after their row when written row by row:
	* their names are read only `withOwnChildren`, never by a nested record.
	* Read off the payloads before the filter hooks: a name a hook adds is not
	* seen.
	*/
	batchRowNamesOf(data, withOwnChildren) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const rowIndexOfKey = /* @__PURE__ */ new Map();
		for (const [rowIndex, row] of data.entries()) {
			const key = row[primaryKeyField];
			if (isMissingPrimaryKey(key)) continue;
			const keyName = this.primaryKeyNameOf(key);
			if (!rowIndexOfKey.has(keyName)) rowIndexOfKey.set(keyName, rowIndex);
		}
		if (rowIndexOfKey.size === 0) return data.map(() => []);
		const nameRow = (key, byNestedRecord, rowNames) => {
			const rowIndex = isMissingPrimaryKey(key) ? void 0 : rowIndexOfKey.get(this.primaryKeyNameOf(key));
			if (rowIndex !== void 0) rowNames.push({
				rowIndex,
				byNestedRecord
			});
		};
		const collectRecordNames = (collectionName, record, isNestedRecord, rowNames) => {
			if (!isPlainObject(record)) return;
			const recordFields = record;
			if (isNestedRecord && collectionName === this.collection) nameRow(recordFields[primaryKeyField], true, rowNames);
			for (const relation of this.schema.relations) {
				if (relation.collection === collectionName && relation.field in recordFields) collectValueNames(relation.related_collection ?? recordFields[relation.meta?.one_collection_field ?? ""], recordFields[relation.field], isNestedRecord, rowNames);
				const oneField = relation.meta?.one_field;
				if ((isNestedRecord || withOwnChildren) && relation.related_collection === collectionName && typeof oneField === "string" && oneField in recordFields) {
					const childNames = [];
					for (const child of childRecordsOf(recordFields[oneField])) if (relation.collection === this.collection && !isPlainObject(child)) nameRow(child, true, childNames);
					else collectRecordNames(relation.collection, child, true, childNames);
					for (const { rowIndex, byNestedRecord } of childNames) rowNames.push({
						rowIndex,
						byNestedRecord: isNestedRecord && byNestedRecord
					});
				}
			}
		};
		const collectValueNames = (relatedCollection, value, isNestedRecord, rowNames) => {
			if (typeof relatedCollection !== "string") return;
			if (isPlainObject(value)) collectRecordNames(relatedCollection, value, true, rowNames);
			else if (relatedCollection === this.collection) nameRow(value, isNestedRecord, rowNames);
		};
		const childRecordsOf = (children) => {
			if (Array.isArray(children)) return children;
			if (!isPlainObject(children)) return [];
			const { create, update } = children;
			return [create, update].filter(Array.isArray).flat();
		};
		return data.map((row) => {
			const rowNames = [];
			collectRecordNames(this.collection, row, false, rowNames);
			return rowNames;
		});
	}
	/**
	* The order to write the batch row by row: a row's own O2M records follow
	* it, so the rows they name go first too. Rows those names put in a cycle
	* keep their order in `writeGroups`, so a child's name never overrides an
	* M2O, an A2O or a nested record's.
	*/
	rowByRowWriteOrderOf(data, writeGroups) {
		const writeRankOfRow = new Map(writeGroups.flat().map((rowIndex, writeRank) => {
			return [rowIndex, writeRank];
		}));
		return this.writeGroupsOf(this.batchRowNamesOf(data, true)).flatMap((writeGroup) => {
			return writeGroup.sort((left, right) => {
				return writeRankOfRow.get(left) - writeRankOfRow.get(right);
			});
		});
	}
	/**
	* The batch's rows in the order to write them, grouped: each row after the
	* rows it names, otherwise in payload order. Rows naming each other in a
	* cycle form one group, in payload order, after the rows the cycle names;
	* every other row is a group of its own. Tarjan's strongly connected
	* components, walked with a stack of its own, so a long parent chain cannot
	* overflow the call stack.
	*/
	writeGroupsOf(batchRowNames) {
		const writeGroups = [];
		const visitIndexOfRow = /* @__PURE__ */ new Map();
		const lowestVisitIndexOfRow = /* @__PURE__ */ new Map();
		const unwrittenRows = [];
		const unwrittenRowSet = /* @__PURE__ */ new Set();
		const pendingRows = [];
		const visitRow = (rowIndex) => {
			visitIndexOfRow.set(rowIndex, visitIndexOfRow.size);
			lowestVisitIndexOfRow.set(rowIndex, visitIndexOfRow.get(rowIndex));
			unwrittenRows.push(rowIndex);
			unwrittenRowSet.add(rowIndex);
			pendingRows.push({
				rowIndex,
				nameIndex: 0
			});
		};
		const lowerVisitIndex = (rowIndex, visitIndex) => {
			lowestVisitIndexOfRow.set(rowIndex, Math.min(lowestVisitIndexOfRow.get(rowIndex), visitIndex));
		};
		for (const startRowIndex of batchRowNames.keys()) {
			if (visitIndexOfRow.has(startRowIndex)) continue;
			visitRow(startRowIndex);
			while (pendingRows.length > 0) {
				const pendingRow = pendingRows.at(-1);
				const rowIndex = pendingRow.rowIndex;
				const rowNames = batchRowNames[rowIndex];
				if (pendingRow.nameIndex < rowNames.length) {
					const namedRowIndex = rowNames[pendingRow.nameIndex].rowIndex;
					pendingRow.nameIndex += 1;
					if (!visitIndexOfRow.has(namedRowIndex)) visitRow(namedRowIndex);
					else if (unwrittenRowSet.has(namedRowIndex)) lowerVisitIndex(rowIndex, visitIndexOfRow.get(namedRowIndex));
					continue;
				}
				pendingRows.pop();
				const lowestVisitIndex = lowestVisitIndexOfRow.get(rowIndex);
				if (pendingRows.length > 0) lowerVisitIndex(pendingRows.at(-1).rowIndex, lowestVisitIndex);
				if (lowestVisitIndex === visitIndexOfRow.get(rowIndex)) {
					const cycleRows = unwrittenRows.splice(unwrittenRows.indexOf(rowIndex));
					for (const cycleRow of cycleRows) unwrittenRowSet.delete(cycleRow);
					writeGroups.push(cycleRows.sort((left, right) => left - right));
				}
			}
		}
		return writeGroups;
	}
	/**
	* `createMany` under `disableBatching`, or when a nested record names
	* another row of the batch: one `createMany` per row, in one
	* transaction, each row with its own filter and insert. As before batching,
	* the actions fire once the transaction commits and the user count is checked
	* once. Each row takes `ItemsService`'s `createMany`: a subclass override
	* already ran for the whole batch, and its side effects (a notification's
	* email) would repeat.
	*/
	async createRowByRow(data, opts, mutationTracker) {
		const rowActionEvents = [];
		const scopedCacheHookDeclarations = opts.scopedCacheHookDeclarations ?? createScopedCacheHookDeclarations(this.schema);
		const createdKeys = await transactionHoldingActions(this.knex, rowActionEvents, async (trx) => {
			const service = this.fork({ knex: trx });
			const rowKeys = [];
			let userIntegrityCheckFlags = UserIntegrityCheckFlag.None;
			const rowOpts = {
				...opts,
				scopedCacheHookDeclarations,
				bypassEmitAction: (actionEvent) => {
					rowActionEvents.push(actionEvent);
				},
				onRequireUserIntegrityCheck: (flags) => {
					userIntegrityCheckFlags |= flags;
				}
			};
			for (const row of data) {
				const createRow = ItemsService.prototype.createMany;
				for (const rowKey of await createRow.call(service, [row], rowOpts)) rowKeys.push(rowKey);
			}
			await this.checkUserIntegrityOnce(userIntegrityCheckFlags, trx, opts);
			return rowKeys;
		}, mutationTracker.snapshot()).catch(async (error) => {
			await this.purgeRolledBackHookWrites(scopedCacheHookDeclarations, opts);
			throw error;
		});
		await emitActionEvents(rowActionEvents, opts);
		return createdKeys;
	}
	/**
	* Report the user-count flags a row-by-row write collected to the caller, or
	* validate them on its transaction when no caller collects them.
	*/
	async checkUserIntegrityOnce(userIntegrityCheckFlags, trx, opts) {
		if (!userIntegrityCheckFlags) return;
		if (opts.onRequireUserIntegrityCheck) opts.onRequireUserIntegrityCheck(userIntegrityCheckFlags);
		else await validateUserCountIntegrity({
			flags: userIntegrityCheckFlags,
			knex: trx
		});
	}
	/**
	* Get items by query.
	*/
	async readByQuery(query, opts) {
		const updatedQuery = opts?.emitEvents !== false ? await emitter_default.emitFilter(this.eventScope === "items" ? ["items.query", `${this.collection}.items.query`] : `${this.eventScope}.query`, query, { collection: this.collection }, {
			database: this.knex,
			schema: this.schema,
			accountability: this.accountability
		}) : query;
		const clearEpochBeforeRules = opts?.skipScopedCacheEpochs === true || !this.accountability || this.accountability.admin ? {} : await readScopedCacheEpochs([]);
		const ownershipInjections = this.scopedCache.ownershipInjections(updatedQuery);
		let ast = await getAstFromQuery({
			collection: this.collection,
			query: withScopedCacheOwnershipInjections(updatedQuery, ownershipInjections),
			accountability: this.accountability
		}, {
			schema: this.schema,
			knex: this.knex
		});
		ast = await processAst({
			ast,
			action: "read",
			accountability: this.accountability
		}, {
			knex: this.knex,
			schema: this.schema
		});
		const scopedCachePlan = await this.scopedCache.planRead(ast, ownershipInjections);
		const scopedCacheEpochs = opts?.skipScopedCacheEpochs === true ? {} : {
			...await readScopedCacheEpochs(scopedCachePlan.collectionsToGuard()),
			...clearEpochBeforeRules
		};
		const records = await runAst(ast, this.schema, this.accountability, {
			knex: this.knex,
			stripNonRequested: opts?.stripNonRequested !== void 0 ? opts.stripNonRequested : true,
			onRowsWithTemporaryFields: (rows) => scopedCachePlan.pinFromRows(rows)
		});
		if (records === null) throw new ForbiddenError();
		const scopedCacheHookDeclarations = createScopedCacheHookDeclarations(this.schema);
		const filteredRecords = opts?.emitEvents !== false ? await emitter_default.emitFilter(this.eventScope === "items" ? ["items.read", `${this.collection}.items.read`] : `${this.eventScope}.read`, records, {
			query: updatedQuery,
			collection: this.collection
		}, {
			database: this.knex,
			schema: this.schema,
			accountability: this.accountability,
			scopedCache: scopedCacheHookDeclarations.scope
		}) : records;
		if (!Array.isArray(filteredRecords)) {
			const answerType = filteredRecords === null ? "null" : typeof filteredRecords;
			throw new Error(`A read filter on "${this.collection}" answered with ${answerType} instead of the list of items it was given.`);
		}
		const { fingerprints: scopedCacheFingerprints, unautopurgeable: scopedCacheUnautopurgeableFingerprints } = await this.scopedCache.readFingerprints({
			ast,
			plan: scopedCachePlan,
			updatedQuery,
			filteredRecords,
			hookDeclarations: scopedCacheHookDeclarations
		});
		if (opts?.emitEvents !== false) emitter_default.emitAction(this.eventScope === "items" ? ["items.read", `${this.collection}.items.read`] : `${this.eventScope}.read`, {
			payload: filteredRecords,
			query: updatedQuery,
			collection: this.collection
		}, {
			database: this.knex || database_default(),
			schema: this.schema,
			accountability: this.accountability
		});
		stripScopedCacheOwnershipInjections(filteredRecords, ownershipInjections);
		return withMeta(filteredRecords, {
			scopedCacheFingerprints,
			scopedCacheUnautopurgeableFingerprints,
			scopedCacheEpochs: foldScopedCacheEpochsFromHookDeclarations(scopedCacheEpochs, scopedCacheHookDeclarations.epochs)
		});
	}
	/**
	* Get single item by primary key.
	*
	* Uses `this.readByQuery` under the hood.
	*/
	async readOne(key, query = {}, opts) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		validateKeys(this.schema, this.collection, primaryKeyField, key);
		const queryWithKey = assign({}, query, { filter: assign({}, query.filter, { [primaryKeyField]: { _eq: key } }) });
		const results = await this.readByQuery(queryWithKey, opts);
		if (results.length === 0) {
			await this.refuseMissingKeyForAdmin(key);
			throw new ForbiddenError({ reason: `No result found for key ${key} in ${this.collection} during items.readOne()` });
		}
		return withMeta(results[0], readMeta(results) ?? { scopedCacheFingerprints: [] });
	}
	/**
	* Get multiple items by primary keys.
	*
	* Uses `this.readByQuery` under the hood.
	*/
	async readMany(keys, query = {}, opts) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		validateKeys(this.schema, this.collection, primaryKeyField, keys);
		const queryWithKey = assign({}, query, { filter: { _and: [{ [primaryKeyField]: { _in: keys } }, query.filter ?? {}] } });
		if (Array.isArray(keys) && keys.length > 0 && !queryWithKey.limit) queryWithKey.limit = keys.length;
		return await this.readByQuery(queryWithKey, opts);
	}
	/**
	* Update multiple items by query.
	*
	* Uses `this.updateMany` under the hood.
	*/
	async updateByQuery(query, data, opts) {
		const keys = await this.getKeysByQuery(query, { emitEvents: opts?.emitEvents ?? true });
		return keys.length ? await this.updateMany(keys, data, opts) : [];
	}
	/**
	* Update a single item by primary key.
	*
	* Uses `this.updateMany` under the hood.
	*/
	async updateOne(key, data, opts) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		validateKeys(this.schema, this.collection, primaryKeyField, key);
		await this.updateMany([key], data, {
			...opts,
			refuseHookAddedRows: opts?.refuseHookAddedRows ?? true,
			refuseMissingKeys: this.accountability?.admin === true || opts?.refuseMissingKeys
		});
		return key;
	}
	/**
	* Update multiple items in a single transaction.
	*/
	async updateBatch(data, opts = {}) {
		if (!Array.isArray(data)) throw new InvalidPayloadError({ reason: "Input should be an array of items" });
		if (data.length === 0) return [];
		const primaryKeyField = this.schema.collections[this.collection].primary;
		return await this.updateGroups(data.map((item) => {
			const primaryKey = item[primaryKeyField];
			if (isMissingPrimaryKey(primaryKey)) throw new InvalidPayloadError({ reason: `Item in update misses primary key` });
			return {
				data: omit(item, primaryKeyField),
				keys: [primaryKey]
			};
		}), opts);
	}
	async updateMany(keys, data, opts = {}) {
		return await this.updateGroups([{
			data,
			keys
		}], opts);
	}
	/**
	* The name of a key of this service's collection, or of `keyCollection`, as
	* `primaryKeyNameOf` (utils/primary-key-name.ts) spells it.
	*/
	primaryKeyNameOf(key, keyCollection = this.collection) {
		return primaryKeyNameOf(key, keyCollection, this.schema);
	}
	/**
	* The rows of this collection a hook declared inert through `skipPurgeFor`,
	* named as primaryKeyNameOf names them, so any spelling of a key finds its row.
	*/
	purgeSkippedKeyNames(declarations) {
		const skippedKeys = declarations.purgeSkippedKeys.get(this.collection);
		return new Set([...skippedKeys ?? []].map((skippedKey) => {
			return this.primaryKeyNameOf(skippedKey);
		}));
	}
	/**
	* The rows of this collection whose slices a hook declared through
	* `purgeBy(…, { forKey })`, named as primaryKeyNameOf names them.
	*/
	purgeDeclaredKeyNames(declarations) {
		const declaredKeys = declarations.purgeDeclaredKeys.get(this.collection);
		return new Set([...declaredKeys ?? []].map((declaredKey) => {
			return this.primaryKeyNameOf(declaredKey);
		}));
	}
	/**
	* Whether a group would write nothing: an empty payload, a primary-key-only one,
	* or one whose every field is an alterations object carrying no item. Decided
	* before any write, so a no-op update writes no row, activity or revision.
	*/
	groupChangesNothing(group, aliases) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const payloadAfterHooks = group.data;
		const isEmptyAlterations = (value) => {
			if (!isPlainObject(value)) return false;
			const alterations = value;
			if (Object.keys(alterations).some((key) => !ALTERATIONS_KEYS.includes(key))) return false;
			return ALTERATIONS_KEYS.every((operation) => {
				return isNil(alterations[operation]) || isEqual(alterations[operation], []);
			});
		};
		const changesNothing = (field) => {
			if (field === primaryKeyField) return true;
			if (aliases.includes(field)) return isEmptyAlterations(payloadAfterHooks[field]);
			return false;
		};
		return Object.keys(payloadAfterHooks ?? {}).every(changesNothing);
	}
	/**
	* Refuses a create filter answering `sameRowAs` for a row that names a key its
	* target row does not hold: the row the caller named would never be written.
	*/
	refuseSameRowNamingAnotherKey(createEntries, rows, primaryKeyField) {
		for (const [index, entry] of createEntries.entries()) {
			const namedKey = rows[index]?.[primaryKeyField];
			if (entry === null || !("sameRowAs" in entry) || namedKey == null) continue;
			let targetIndex = entry.sameRowAs;
			let targetEntry = createEntries[targetIndex];
			while (targetEntry !== null && "sameRowAs" in targetEntry) {
				targetIndex = targetEntry.sameRowAs;
				targetEntry = createEntries[targetIndex];
			}
			let targetKey = void 0;
			if (targetEntry !== null && "key" in targetEntry) targetKey = targetEntry.key;
			else if (targetEntry !== null) targetKey = targetEntry.data[primaryKeyField];
			else targetKey = rows[targetIndex]?.[primaryKeyField];
			if (targetKey != null && this.primaryKeyNameOf(targetKey) === this.primaryKeyNameOf(namedKey)) continue;
			let targetKeyWording = targetKey == null ? "none" : `the key ${JSON.stringify(targetKey)}`;
			if (targetEntry === null) targetKeyWording += ", cancelled by a hook";
			throw new InvalidPayloadError({ reason: oneLine`
					A filter hook answered row ${JSON.stringify(index)} of
					${JSON.stringify(this.collection)} as the same row as row
					${JSON.stringify(targetIndex)}, but row ${JSON.stringify(index)}
					names the key ${JSON.stringify(namedKey)} and row
					${JSON.stringify(targetIndex)} ${targetKeyWording}
				` });
		}
	}
	/**
	* Refuses a change that names an existing o2m child for several rows: each row
	* would take the child from the one before, leaving it on the last. An m2m's
	* existing junction row is such a child; a child created inline is each row's
	* own. Rows are counted over every group, so two rows of a batch can't share a
	* child either. Run only when the caller asks (`refuseChildJoiningSeveralRows`).
	*/
	refuseChildJoiningSeveralRows(writingGroups) {
		for (const relation of this.schema.relations) {
			const childrenField = relation.meta?.one_field;
			if (relation.related_collection !== this.collection || !childrenField) continue;
			const childPrimaryKeyField = this.schema.collections[relation.collection].primary;
			const joiningRowNames = /* @__PURE__ */ new Map();
			for (const group of writingGroups) {
				const childrenValue = group.data[childrenField];
				let namedChildren = [childrenValue].flat();
				if (!Array.isArray(childrenValue)) namedChildren = [childrenValue?.update].filter(Array.isArray).flat();
				const joiningChildKeys = new Set(namedChildren.map((namedChild) => {
					if (isPlainObject(namedChild)) return namedChild[childPrimaryKeyField];
					return namedChild;
				}).filter((childKey) => !isMissingPrimaryKey(childKey)).map((childKey) => {
					return this.primaryKeyNameOf(childKey, relation.collection);
				}));
				for (const joiningChildKey of joiningChildKeys) {
					const rowNames = new Set([...joiningRowNames.get(joiningChildKey) ?? [], ...group.keys.map((rowKey) => this.primaryKeyNameOf(rowKey))]);
					if (rowNames.size > 1) throw new InvalidPayloadError({ reason: oneLine`
								${JSON.stringify(joiningChildKey)} can't join more than
								one ${JSON.stringify(this.collection)}
							` });
					joiningRowNames.set(joiningChildKey, rowNames);
				}
			}
		}
	}
	/**
	* The user integrity checks writing these groups calls for. Handed the groups
	* the hooks left, so a field a hook adds counts like the caller's own.
	*/
	requiredIntegrityChecks(_groups) {
		return UserIntegrityCheckFlag.None;
	}
	/**
	* Refuses rows a create would insert. Handed them after the hooks and the
	* permission presets, inside the create's transaction.
	*/
	async validateRowsToCreate(_rows, _trx) {}
	/**
	* Refuses groups an update would write. Handed the groups the hooks left,
	* with the permission presets, inside the update's transaction.
	*/
	async validateGroupsToUpdate(_groups, _trx, _opts) {}
	/**
	* Refuses keys a delete would take. Handed them after the hooks and the access
	* check, inside the delete's transaction.
	*/
	async validateKeysToDelete(_keys, _opts, _trx) {}
	/**
	* What writing these groups sets off once they are written — a cache clear,
	* a logout. Handed the groups the hooks left.
	*/
	async applyUpdateSideEffects(_groups, _opts) {}
	/**
	* Hand the rows a mutation wrote to its `.created` or `.updated` filters,
	* inside the transaction before it commits: a hook that throws rolls the
	* mutation back, and a hook writing through `context.transaction` commits with
	* it. The rows are already written, so a hook answering anything is refused,
	* and one changing them in place changes only what the action is handed.
	*
	* A row is the payload as written, presets applied and its key set, not the
	* row read back: no database default, relations as the caller sent them. A
	* nested create or update emits its own event, from its own service.
	*
	* Bounds: on a transaction the caller opened, a throw rolls back only when
	* the caller does; a retried transaction runs the hooks again; a hook writing
	* the same collection through `ItemsService` emits again.
	*/
	async emitWrittenEvent(writtenAction, writtenRows, keys, trx, declarations) {
		await emitter_default.emitWrittenFilter(this.eventScope === "items" ? [`items.${writtenAction}`, `${this.collection}.items.${writtenAction}`] : `${this.eventScope}.${writtenAction}`, writtenRows, {
			keys,
			collection: this.collection
		}, {
			transaction: trx,
			database: trx,
			schema: this.schema,
			accountability: this.accountability,
			scopedCache: { purgeBy: declarations.purgeHandleFor(this.collection).purgeBy }
		});
	}
	/**
	* Update rows in groups, each group one change applied to the keys it names.
	*
	* Every update entrypoint funnels through here so the `items.update` events fire
	* once for the whole update, carrying every group, rather than once per row.
	*/
	async updateGroups(groups, opts = {}) {
		const mutationTracker = opts.mutationTracker ?? this.createMutationTracker();
		opts.mutationTracker = mutationTracker;
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const inputKeys = groups.flatMap((group) => group.keys);
		const keyNameOf = (key) => this.primaryKeyNameOf(key);
		const untrackInputKeys = mutationTracker.snapshot();
		if (!opts.bypassLimits) mutationTracker.trackMutations(inputKeys.length);
		validateKeys(this.schema, this.collection, primaryKeyField, inputKeys);
		if (groups.some((group) => !isPlainObject(group.data))) throw new InvalidPayloadError({ reason: `Each update group needs a "data" object` });
		if (inputKeys.length === 0) return [];
		const updateEvent = this.eventScope === "items" ? ["items.update", `${this.collection}.items.update`] : `${this.eventScope}.update`;
		let scopedCacheHookDeclarations = opts.scopedCacheHookDeclarations ?? createScopedCacheHookDeclarations(this.schema);
		const refusesRepeatedPks = opts.onRepeatedPk !== "lastWins";
		const sentKeyNames = /* @__PURE__ */ new Set();
		const sentGroups = groups.map((group) => {
			if (!refusesRepeatedPks) return group;
			const groupKeyNames = /* @__PURE__ */ new Set();
			const uniqueKeys = [];
			for (const key of group.keys) {
				const keyName = keyNameOf(key);
				if (sentKeyNames.has(keyName)) throw new InvalidPayloadError({ reason: opts.onRepeatedPk === void 0 ? `Row ${keyName} is sent more than once; send each row once` : oneLine`
								Row ${keyName} is sent more than once; send each row once, or
								pass ${opts.lastWinsSpelling ?? "onRepeatedPk=lastWins"}
							` });
				if (!groupKeyNames.has(keyName)) {
					groupKeyNames.add(keyName);
					uniqueKeys.push(key);
				}
			}
			groupKeyNames.forEach((keyName) => sentKeyNames.add(keyName));
			return {
				data: group.data,
				keys: uniqueKeys
			};
		});
		if (resolveMutationBatching(opts) === "disableBatching" && groups.length > 1) {
			untrackInputKeys();
			return await this.updateGroupByGroup(groups, opts, mutationTracker);
		}
		const groupListRefusal = () => {
			return new InvalidPayloadError({ reason: oneLine`
					A "${this.eventScope}.update" filter hook must return the
					{ data, keys }[] it received, a row it wrote itself as { key }, no
					key both; a hook that handles one row maps them with mapUpdateRows
				` });
		};
		const aliasFields = Object.values(this.schema.collections[this.collection].fields).filter((field) => field.alias === true).map((field) => field.field);
		const changedInputKeys = groups.flatMap((group) => {
			return this.groupChangesNothing(group, aliasFields) ? [] : group.keys;
		});
		const readKeyNames = new Set(changedInputKeys.map((key) => keyNameOf(key)));
		const inputKeyNames = new Set(inputKeys.map((key) => keyNameOf(key)));
		const takeoverUndeclaredAmong = (changedKeys) => {
			const declaredKeyNames = this.purgeDeclaredKeyNames(scopedCacheHookDeclarations);
			return changedKeys.some((key) => {
				return !readKeyNames.has(keyNameOf(key)) && !declaredKeyNames.has(keyNameOf(key));
			});
		};
		let refusedAnswer = null;
		let failedWrite = null;
		const { rowKeys, writingGroups, writtenKeys, oldScopedCacheSnapshot, takeoverUndeclared, applied, nestedActionEvents } = await transaction(this.knex, async (trx) => {
			refusedAnswer = null;
			failedWrite = null;
			if (opts.scopedCacheHookDeclarations === void 0) scopedCacheHookDeclarations = createScopedCacheHookDeclarations(this.schema);
			const service = this.fork({ knex: trx });
			const applied$1 = [];
			const nestedActionEvents$1 = [];
			const attemptSentGroups = sentGroups.map((group) => {
				return {
					data: cloneDeep(group.data),
					keys: [...group.keys]
				};
			});
			const guardedPayload = refuseFieldAccess(attemptSentGroups, Object.keys(this.schema.collections[this.collection].fields), groupListRefusal);
			const inputScopedCacheSnapshot = await service.scopedCache.snapshot(changedInputKeys);
			const answeredGroups = opts.emitEvents !== false ? await emitter_default.emitFilter(updateEvent, guardedPayload, { collection: this.collection }, {
				transaction: trx,
				database: trx,
				schema: this.schema,
				accountability: this.accountability,
				scopedCache: scopedCacheHookDeclarations.purgeHandleFor(this.collection)
			}) : attemptSentGroups;
			const groupsAfterHooks = answeredGroups === guardedPayload ? attemptSentGroups : answeredGroups;
			const refuseHookAnswer = (refusal) => {
				refusedAnswer = {
					groupsAfterHooks,
					inputScopedCacheSnapshot
				};
				return refusal;
			};
			if (groupsAfterHooks === null) {
				if (!opts.allowFilterCancel) throw refuseHookAnswer(new InvalidPayloadError({ reason: oneLine`
								A filter hook cancelled the update, but this operation
								requires it
							` }));
				if (opts.refuseMissingKeys) await this.refuseKeysNoRowHolds(inputKeys, trx);
				return {
					rowKeys: inputKeys.map(() => null),
					writingGroups: [],
					writtenKeys: [],
					oldScopedCacheSnapshot: inputScopedCacheSnapshot,
					takeoverUndeclared: false,
					applied: applied$1,
					nestedActionEvents: nestedActionEvents$1
				};
			}
			if (!(Array.isArray(groupsAfterHooks) && carriesOnlyIndices(groupsAfterHooks) && groupsAfterHooks.every((entry) => {
				return isUpdateGroup(entry) || isTakenOverRow(entry);
			}))) throw refuseHookAnswer(groupListRefusal());
			const dataGroups = groupsAfterHooks.filter(isUpdateGroup);
			const takenOverKeys = groupsAfterHooks.filter(isTakenOverRow).map((entry) => entry.key);
			const answeredKeys = [...dataGroups.flatMap((group) => group.keys), ...takenOverKeys];
			const hookAddedKeys = answeredKeys.filter((key) => {
				return !inputKeyNames.has(keyNameOf(key));
			});
			try {
				if (!opts.bypassLimits && hookAddedKeys.length > 0) mutationTracker.trackMutations(hookAddedKeys.length);
				validateKeys(this.schema, this.collection, primaryKeyField, answeredKeys);
			} catch (error) {
				throw refuseHookAnswer(error);
			}
			if (opts.refuseHookAddedRows && hookAddedKeys.length > 0) throw refuseHookAnswer(new InvalidPayloadError({ reason: oneLine`
							A "${this.eventScope}.update" filter hook answered updateOne
							with row ${keyNameOf(hookAddedKeys[0])}, which it was not sent
						` }));
			const groupedKeyNames = new Set(dataGroups.flatMap((group) => {
				return group.keys.map((key) => keyNameOf(key));
			}));
			const doublyAnsweredKey = takenOverKeys.find((key) => {
				return groupedKeyNames.has(keyNameOf(key));
			});
			if (doublyAnsweredKey !== void 0) throw refuseHookAnswer(new InvalidPayloadError({ reason: oneLine`
							A "${this.eventScope}.update" filter hook took row
							${keyNameOf(doublyAnsweredKey)} over as { key } but also left it
							in a { data, keys } group; answer each row one way
						` }));
			const answeredKeyCounts = /* @__PURE__ */ new Map();
			for (const key of answeredKeys) {
				const keyName = keyNameOf(key);
				const answeredCount = (answeredKeyCounts.get(keyName) ?? 0) + 1;
				if (refusesRepeatedPks && opts.refuseHookAddedRows !== false && answeredCount > 1) throw refuseHookAnswer(new InvalidPayloadError({ reason: oneLine`
								A "${this.eventScope}.update" filter hook answered with row
								${keyName} more than once
							` }));
				answeredKeyCounts.set(keyName, answeredCount);
			}
			const rowKeys$1 = inputKeys.map((key) => {
				const keyName = keyNameOf(key);
				const answeredCount = answeredKeyCounts.get(keyName) ?? 0;
				if (!refusesRepeatedPks) answeredKeyCounts.set(keyName, answeredCount - 1);
				return answeredCount > 0 ? key : null;
			});
			if (!opts.allowFilterCancel && rowKeys$1.includes(null)) throw refuseHookAnswer(new InvalidPayloadError({ reason: oneLine`
							A filter hook cancelled a row of the update, but this operation
							requires it
						` }));
			const relationalFields = new Set(this.schema.relations.filter((relation) => relation.collection === this.collection).map((relation) => relation.field));
			const writingGroups$1 = mergeUpdateGroups(dataGroups, (groupData) => {
				return Object.entries(groupData).some(([field, value]) => {
					const nestsAnItem = typeof value === "object" && value !== null;
					return aliasFields.includes(field) || relationalFields.has(field) && nestsAnItem;
				});
			}, keyNameOf).filter((group) => {
				return group.keys.length > 0 && !this.groupChangesNothing(group, aliasFields);
			});
			for (const key of takenOverKeys) scopedCacheHookDeclarations.takenOverKeys.add(takenOverScopedCacheKey(this.collection, key));
			const skippedKeyNames = this.purgeSkippedKeyNames(scopedCacheHookDeclarations);
			const changedTakenOverKeys = takenOverKeys.filter((key) => {
				return !skippedKeyNames.has(keyNameOf(key));
			});
			const takeoverUndeclared$1 = takeoverUndeclaredAmong(changedTakenOverKeys);
			const directusWrittenKeys = writingGroups$1.flatMap((group) => group.keys);
			const writtenKeys$1 = [...directusWrittenKeys, ...changedTakenOverKeys];
			const writtenKeyNames = new Set(writtenKeys$1.map((key) => keyNameOf(key)));
			const hookAddedScopedCacheSnapshot = await service.scopedCache.snapshot(writtenKeys$1.filter((key) => !readKeyNames.has(keyNameOf(key)))).catch(() => {
				return {
					canResolveSlicesFromRows: false,
					rows: []
				};
			});
			const oldScopedCacheSnapshot$1 = {
				canResolveSlicesFromRows: inputScopedCacheSnapshot.canResolveSlicesFromRows && hookAddedScopedCacheSnapshot.canResolveSlicesFromRows,
				rows: [...inputScopedCacheSnapshot.rows.filter((snapshotRow) => {
					return writtenKeyNames.has(keyNameOf(snapshotRow.key));
				}), ...hookAddedScopedCacheSnapshot.rows]
			};
			const hookAddedWrittenKeys = directusWrittenKeys.filter((key) => {
				return !inputKeyNames.has(keyNameOf(key));
			});
			if (opts.onHookAddedRows && hookAddedWrittenKeys.length > 0) opts.onHookAddedRows(hookAddedWrittenKeys, {
				canResolveSlicesFromRows: oldScopedCacheSnapshot$1.canResolveSlicesFromRows,
				rows: oldScopedCacheSnapshot$1.rows.filter((snapshotRow) => {
					return !inputKeyNames.has(keyNameOf(snapshotRow.key));
				})
			});
			const answeredUpdate = {
				rowKeys: rowKeys$1,
				writingGroups: writingGroups$1,
				writtenKeys: writtenKeys$1,
				oldScopedCacheSnapshot: oldScopedCacheSnapshot$1,
				takeoverUndeclared: takeoverUndeclared$1,
				applied: applied$1,
				nestedActionEvents: nestedActionEvents$1
			};
			failedWrite = {
				writtenKeys: writtenKeys$1,
				changedTakenOverKeys,
				oldScopedCacheSnapshot: oldScopedCacheSnapshot$1,
				takeoverUndeclared: takeoverUndeclared$1
			};
			if (opts.refuseMissingKeys) {
				const writtenKeyNamesByDirectus = new Set(directusWrittenKeys.map((key) => keyNameOf(key)));
				const unwrittenInputKeys = inputKeys.filter((key) => {
					return !writtenKeyNamesByDirectus.has(keyNameOf(key));
				});
				if (unwrittenInputKeys.length > 0) await this.refuseKeysNoRowHolds(unwrittenInputKeys, trx);
			}
			if (writingGroups$1.length === 0) return answeredUpdate;
			let userIntegrityCheckFlags = (opts.userIntegrityCheckFlags ?? UserIntegrityCheckFlag.None) | this.requiredIntegrityChecks(writingGroups$1);
			if (this.accountability) for (const group of writingGroups$1) await validateAccess({
				accountability: this.accountability,
				action: "update",
				collection: this.collection,
				primaryKeys: [...group.keys].sort(),
				fields: Object.keys(group.data)
			}, {
				schema: this.schema,
				knex: trx
			});
			const presetGroups = [];
			for (const group of writingGroups$1) presetGroups.push({
				...group,
				data: this.accountability ? await processPayload({
					accountability: this.accountability,
					action: "update",
					collection: this.collection,
					payload: group.data,
					nested: this.nested
				}, {
					knex: trx,
					schema: this.schema
				}) : group.data
			});
			if (opts.refuseChildJoiningSeveralRows) this.refuseChildJoiningSeveralRows(presetGroups);
			await this.validateGroupsToUpdate(presetGroups, trx, {
				...opts,
				bypassEmitAction: (actionEvent) => {
					nestedActionEvents$1.push(actionEvent);
				}
			});
			const appliedGroups = await service.applyUpdateGroups(presetGroups, aliasFields, {
				...opts,
				mutationTracker,
				onRequireUserIntegrityCheck: (flags) => {
					userIntegrityCheckFlags |= flags;
				}
			}, nestedActionEvents$1);
			applied$1.push(...appliedGroups);
			if (userIntegrityCheckFlags) if (opts.onRequireUserIntegrityCheck) opts.onRequireUserIntegrityCheck(userIntegrityCheckFlags);
			else await validateUserCountIntegrity({
				flags: userIntegrityCheckFlags,
				knex: trx
			});
			if (opts.emitEvents !== false) await this.emitWrittenEvent("updated", applied$1, directusWrittenKeys, trx, scopedCacheHookDeclarations);
			return answeredUpdate;
		}, mutationTracker.snapshot()).catch(async (error) => {
			if (failedWrite !== null) {
				const { writtenKeys: writtenKeys$1, changedTakenOverKeys, oldScopedCacheSnapshot: oldScopedCacheSnapshot$1, takeoverUndeclared: takeoverUndeclared$1 } = failedWrite;
				if (this.knex.isTransaction) {
					await this.purgeUpdatedScopedCache(writtenKeys$1, oldScopedCacheSnapshot$1, scopedCacheHookDeclarations, opts, takeoverUndeclared$1);
					await this.purgeHookWrittenScopedCache(changedTakenOverKeys, scopedCacheHookDeclarations, opts);
				} else if (changedTakenOverKeys.length > 0) await this.purgeUpdatedScopedCache(changedTakenOverKeys, oldScopedCacheSnapshot$1, scopedCacheHookDeclarations, opts, takeoverUndeclared$1);
				else await this.purgeDeclaredScopedCache(scopedCacheHookDeclarations, opts);
			} else if (refusedAnswer !== null) {
				const { groupsAfterHooks, inputScopedCacheSnapshot } = refusedAnswer;
				const skippedKeyNames = this.purgeSkippedKeyNames(scopedCacheHookDeclarations);
				const changedKeys = Array.isArray(groupsAfterHooks) ? groupsAfterHooks.filter(isTakenOverRow).map((entry) => entry.key).filter((key) => !skippedKeyNames.has(keyNameOf(key))) : [];
				if (changedKeys.length > 0) {
					const changedKeyNames = new Set(changedKeys.map((key) => keyNameOf(key)));
					await this.purgeUpdatedScopedCache(changedKeys, {
						canResolveSlicesFromRows: inputScopedCacheSnapshot.canResolveSlicesFromRows,
						rows: inputScopedCacheSnapshot.rows.filter((snapshotRow) => {
							return changedKeyNames.has(keyNameOf(snapshotRow.key));
						})
					}, scopedCacheHookDeclarations, opts, takeoverUndeclaredAmong(changedKeys));
				} else await this.purgeDeclaredScopedCache(scopedCacheHookDeclarations, opts);
				await this.purgeHookWrittenScopedCache(changedKeys, scopedCacheHookDeclarations, opts);
			} else {
				await this.purgeDeclaredScopedCache(scopedCacheHookDeclarations, opts);
				await this.purgeHookWrittenScopedCache([], scopedCacheHookDeclarations, opts);
			}
			throw error;
		});
		if (writtenKeys.length === 0) await this.purgeDeclaredScopedCache(scopedCacheHookDeclarations, opts);
		else await this.purgeUpdatedScopedCache(writtenKeys, oldScopedCacheSnapshot, scopedCacheHookDeclarations, opts, takeoverUndeclared);
		if (writingGroups.length === 0) return rowKeys;
		if (opts.emitEvents !== false) {
			const actionContext = {
				database: database_default(),
				schema: this.schema,
				accountability: this.accountability
			};
			await emitActionEvents([{
				event: updateEvent,
				meta: {
					payload: applied,
					collection: this.collection
				},
				context: actionContext
			}, ...nestedActionEvents], opts);
		} else await emitActionEvents(nestedActionEvents, opts);
		await this.applyUpdateSideEffects(writingGroups, opts);
		return rowKeys;
	}
	/**
	* `updateGroups` under `disableBatching`: one `updateGroups` per group, in
	* one transaction, each group with its own filter, write and action, and the
	* user count checked once, as `updateBatch` did before batching. The actions
	* wait for the commit: none for a group rolled back, and a hook writing the row
	* through its own connection would wait on the row lock this transaction holds
	* while it awaits that hook. Each group takes `ItemsService`'s `updateGroups`,
	* for the reason `createRowByRow` gives.
	*/
	async updateGroupByGroup(groups, opts, mutationTracker) {
		const scopedCacheHookDeclarations = opts.scopedCacheHookDeclarations ?? createScopedCacheHookDeclarations(this.schema);
		const { rowKeys, groupEvents } = await transaction(this.knex, async (trx) => {
			const service = this.fork({ knex: trx });
			const rowKeys$1 = [];
			const groupEvents$1 = [];
			let userIntegrityCheckFlags = UserIntegrityCheckFlag.None;
			const groupOpts = {
				...opts,
				scopedCacheHookDeclarations,
				bypassEmitAction: (actionEvent) => {
					groupEvents$1.push(actionEvent);
				},
				onRequireUserIntegrityCheck: (flags) => {
					userIntegrityCheckFlags |= flags;
				}
			};
			for (const group of groups) {
				const updateGroup = ItemsService.prototype.updateGroups;
				for (const rowKey of await updateGroup.call(service, [group], groupOpts)) rowKeys$1.push(rowKey);
			}
			await this.checkUserIntegrityOnce(userIntegrityCheckFlags, trx, opts);
			return {
				rowKeys: rowKeys$1,
				groupEvents: groupEvents$1
			};
		}, mutationTracker.snapshot()).catch(async (error) => {
			await this.purgeRolledBackHookWrites(scopedCacheHookDeclarations, opts);
			throw error;
		});
		await emitActionEvents(groupEvents, opts);
		return rowKeys;
	}
	/**
	* Purge what the hooks of a row-by-row write wrote through a connection of their
	* own. The purge of each row that succeeded waits on the shared transaction, so
	* its rollback drops them, while those writes have landed.
	*/
	async purgeRolledBackHookWrites(declarations, opts) {
		if (!shouldClearCache(this.cache, opts, this.collection)) return;
		const takenOverKeys = this.changedTakenOverKeys(declarations);
		if (this.knex.isTransaction) await this.purgeHookWrittenScopedCache(takenOverKeys, declarations, opts);
		else await this.purgeCreatedScopedCache(takenOverKeys, takenOverKeys, declarations, 0, opts);
	}
	/**
	* The rows of this collection a hook took over, written by the hook itself;
	* one it declared inert wrote nothing.
	*/
	changedTakenOverKeys(declarations) {
		const inertKeyNames = this.inertTakenOverKeyNames(declarations);
		return this.takenOverKeysOf(declarations).filter((takenOverKey) => {
			return !inertKeyNames.has(this.primaryKeyNameOf(takenOverKey));
		});
	}
	/**
	* The rows of this collection a hook took over and declared inert through
	* `skipPurgeFor`, named as primaryKeyNameOf names them.
	*/
	inertTakenOverKeyNames(declarations) {
		const skippedKeyNames = this.purgeSkippedKeyNames(declarations);
		return new Set(this.takenOverKeysOf(declarations).map((takenOverKey) => this.primaryKeyNameOf(takenOverKey)).filter((takenOverName) => skippedKeyNames.has(takenOverName)));
	}
	/**
	* The rows of this collection a hook took over, from the `firstIndex`-th
	* take-over recorded on.
	*/
	takenOverKeysOf(declarations, firstIndex = 0) {
		const takenOverPrefix = takenOverScopedCacheKey(this.collection, "");
		return [...declarations.takenOverKeys].slice(firstIndex).filter((takenOverName) => takenOverName.startsWith(takenOverPrefix)).map((takenOverName) => takenOverName.slice(takenOverPrefix.length));
	}
	/**
	* Purge the slices the written rows sat in before the update and the ones they
	* sit in now (old ∪ new), re-read from the stored rows rather than the post-hook
	* payload: a DB trigger or type coercion can rewrite the scope column on write
	* (same rule as createMany). "Now" is committed only when this call owns the
	* transaction; from a hook it shares the caller's and this purge runs pre-commit
	* — https://github.com/jclaveau/directus/issues/363
	*
	* A re-read that fails, as any read does on a Postgres transaction an error
	* aborted, leaves the new slices unknown, so the collection is purged whole.
	*/
	async purgeUpdatedScopedCache(writtenKeys, oldScopedCacheSnapshot, declarations, opts, takeoverUndeclared) {
		if (!shouldClearCache(this.cache, opts, this.collection)) return;
		if (takeoverUndeclared) {
			await this.scopedCache.purge(null, declarations, [], { includeBareFingerprint: opts.purgeBareFingerprint !== false });
			return;
		}
		const newScopedCacheSnapshot = await this.scopedCache.snapshot(writtenKeys).catch(() => null);
		await this.scopedCache.purge(scopedCacheMutatedFingerprints(oldScopedCacheSnapshot, newScopedCacheSnapshot), declarations, [], {
			includeBareFingerprint: opts.purgeBareFingerprint !== false,
			rows: newScopedCacheSnapshot === null ? void 0 : scopedCacheUpdatedRows(oldScopedCacheSnapshot, newScopedCacheSnapshot)
		});
	}
	/**
	* Purge what a create wrote: the rows it inserted or a hook took over, and
	* whatever its hooks declared.
	*/
	async purgeCreatedScopedCache(writtenKeys, takenOverRowKeys, declarations, declaredPurgesAtStart, opts) {
		const takenOverKeyNames = new Set(takenOverRowKeys.map((key) => {
			return this.primaryKeyNameOf(key);
		}));
		const skippedKeyNames = this.purgeSkippedKeyNames(declarations);
		const declaredKeyNames = this.purgeDeclaredKeyNames(declarations);
		const changedKeys = writtenKeys.filter((key) => {
			const keyName = this.primaryKeyNameOf(key);
			return !takenOverKeyNames.has(keyName) || !skippedKeyNames.has(keyName);
		});
		if (changedKeys.length === 0) {
			if (declarations.purgeFingerprints.length === declaredPurgesAtStart) return;
			await this.purgeDeclaredScopedCache(declarations, opts);
			return;
		}
		const scopedCacheSnapshot = takenOverRowKeys.some((key) => {
			const keyName = this.primaryKeyNameOf(key);
			return !skippedKeyNames.has(keyName) && !declaredKeyNames.has(keyName);
		}) ? null : await this.scopedCache.snapshot(changedKeys).catch(() => null);
		await this.scopedCache.purge(scopedCacheMutatedFingerprints(scopedCacheSnapshot), declarations, [], {
			includeBareFingerprint: opts.purgeBareFingerprint !== false,
			rows: scopedCacheWrittenRows(scopedCacheSnapshot)
		});
	}
	/**
	* Purge only what a hook declared via `purgeBy`, for an update that wrote
	* nothing of its own: a cancel, a no-op, or a failure. A cancel or a failure can
	* follow a hook's out-of-band write, so the declaration stands, while
	* `includeBareFingerprint: false` leaves this collection's own bare fingerprint
	* warm. A plain no-op declares nothing and so purges nothing.
	*/
	async purgeDeclaredScopedCache(declarations, opts) {
		if (declarations.purgeFingerprints.length === 0 || !shouldClearCache(this.cache, opts, this.collection)) return;
		await this.scopedCache.purge([], declarations, [], { includeBareFingerprint: false });
	}
	/**
	* Purge, now and through the pool, what a failed mutation's hooks wrote through a
	* connection of their own: the rows they took over, and what they declared. On
	* the caller's transaction, the mutation's own purge waits for that transaction
	* to commit, and its rollback drops the purge while those writes have landed.
	*
	* A takeover purges the collection whole: its old slice is unknown.
	*/
	async purgeHookWrittenScopedCache(takenOverKeys, declarations, opts) {
		if (!this.knex.isTransaction || !shouldClearCache(this.cache, opts, this.collection)) return;
		const skippedKeyNames = this.purgeSkippedKeyNames(declarations);
		const poolScopedCache = new ItemScopedCacheService(this.collection, this.schema, database_default(), this.cache, this.accountability);
		if (takenOverKeys.some((key) => {
			return !skippedKeyNames.has(this.primaryKeyNameOf(key));
		})) await poolScopedCache.purge(null, declarations, [], { includeBareFingerprint: opts.purgeBareFingerprint !== false });
		else if (declarations.purgeFingerprints.length > 0) await poolScopedCache.purge([], declarations, [], { includeBareFingerprint: false });
	}
	/**
	* Apply one group's change to the rows it names, in its own transaction.
	*
	* The `items.update` events belong to the whole update and are emitted by
	* `updateGroups` around the loop, never here. Returns what was written: the
	* payload after presets, and the keys it reached. A group that changes nothing
	* never gets here — `updateGroups` filters those out before the transaction —
	* and `updateGroups` has checked the caller may update every group's rows
	* and applied the presets to `group.data`.
	*/
	async applyUpdateGroup(group, aliases, opts, nestedActionEvents) {
		const keys = [...group.keys].sort();
		const payloadWithPresets = group.data;
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const fields = Object.keys(this.schema.collections[this.collection].fields);
		const preMutationError = opts.preMutationError ?? group.keys.map((key) => opts.preMutationErrorsByKey?.get(String(key))).find((keyError) => keyError !== void 0);
		if (preMutationError) throw preMutationError;
		await transaction(this.knex, async (trx) => {
			const payloadService = new PayloadService(this.collection, {
				accountability: this.accountability,
				knex: trx,
				schema: this.schema,
				nested: this.nested
			});
			const { payloads: payloadsWithA2O, revisionsByParent: revisionsM2OAndA2OByParent, nestedActionEvents: nestedActionEventsM2OAndA2O, userIntegrityCheckFlags: userIntegrityCheckFlagsM2OAndA2O } = await payloadService.processM2OAndA2O([payloadWithPresets], opts);
			const payloadWithA2O = payloadsWithA2O[0];
			const payloadWithoutAliasAndPK = pick(payloadWithA2O, without(fields, primaryKeyField, ...aliases));
			const payloadWithTypeCasting = await payloadService.processValues("update", payloadWithoutAliasAndPK);
			let updatedRowCount = 0;
			if (Object.keys(payloadWithTypeCasting).length > 0) try {
				updatedRowCount = await trx(this.collection).update(payloadWithTypeCasting).whereIn(primaryKeyField, keys);
			} catch (err) {
				throw await translateDatabaseError(err, payloadWithPresets, this.knex, {
					collection: this.collection,
					operation: "update"
				});
			}
			if (opts.refuseMissingKeys && updatedRowCount < keys.length) await this.refuseKeysNoRowHolds(keys, trx);
			const childrenRevisions = [...revisionsM2OAndA2OByParent[0]];
			let userIntegrityCheckFlags = opts.userIntegrityCheckFlags ?? UserIntegrityCheckFlag.None | userIntegrityCheckFlagsM2OAndA2O;
			nestedActionEvents.push(...nestedActionEventsM2OAndA2O);
			const { revisionsByParent, nestedActionEvents: nestedActionEventsO2M, userIntegrityCheckFlags: userIntegrityCheckFlagsO2M } = await payloadService.processO2M(keys.map((key) => ({
				data: payloadWithA2O,
				key
			})), opts);
			childrenRevisions.push(...revisionsByParent.flat());
			nestedActionEvents.push(...nestedActionEventsO2M);
			userIntegrityCheckFlags |= userIntegrityCheckFlagsO2M;
			if (userIntegrityCheckFlags) if (opts?.onRequireUserIntegrityCheck) opts.onRequireUserIntegrityCheck(userIntegrityCheckFlags);
			else await validateUserCountIntegrity({
				flags: userIntegrityCheckFlags,
				knex: trx
			});
			await this.recordUpdatedRows(trx, keys.map((key) => ({
				key,
				payload: payloadWithTypeCasting
			})), childrenRevisions, opts, nestedActionEvents);
		}, opts.mutationTracker.snapshot());
		return {
			data: group.data,
			keys: group.keys
		};
	}
	/**
	* Apply the groups in the caller's order.
	*
	* On postgres, groups side by side that set the same scalar columns, on rows
	* none of the others names, are written by one `batchUpdate` statement per
	* chunk; every other group by `applyUpdateGroup` alone.
	*
	* TODO(#610): sqlite / mariadb / cockroachdb keep one statement per group.
	*/
	async applyUpdateGroups(groups, aliases, opts, nestedActionEvents) {
		const appliedGroups = [];
		for (const groupRun of this.splitBatchRuns(groups, aliases, opts)) if (groupRun.length === 1) appliedGroups.push(await this.applyUpdateGroup(groupRun[0], aliases, opts, nestedActionEvents));
		else appliedGroups.push(...await this.applyUpdateBatch(groupRun, aliases, opts, nestedActionEvents));
		return appliedGroups;
	}
	/**
	* Cut the groups, in order, into runs one statement can write: groups side by
	* side setting the same columns, none naming a row another of the run names.
	* A group no batch can carry is a run of its own.
	*/
	splitBatchRuns(groups, aliases, opts) {
		const groupRuns = [];
		let runColumns = null;
		let runKeyNames = /* @__PURE__ */ new Set();
		for (const group of groups) {
			const batchColumns = this.batchColumnsOf(group, aliases, opts);
			const keyNames = group.keys.map((key) => this.primaryKeyNameOf(key));
			if (batchColumns === null || batchColumns !== runColumns || keyNames.some((keyName) => runKeyNames.has(keyName))) {
				groupRuns.push([]);
				runColumns = batchColumns;
				runKeyNames = /* @__PURE__ */ new Set();
			}
			groupRuns.at(-1).push(group);
			for (const keyName of keyNames) runKeyNames.add(keyName);
		}
		return groupRuns;
	}
	/**
	* The columns a group sets, serialized for `splitBatchRuns` to compare, or
	* null where no batch can carry the group: on a dialect without a json batch,
	* behind a stored refusal, or setting an alias, a nested item, an object value
	* or a field whose type is not in `jsonBatchUpdateTypes`.
	*/
	batchColumnsOf(group, aliases, opts) {
		const collectionSchema = this.schema.collections[this.collection];
		const isRefused = opts.preMutationError !== void 0 || opts.refuseMissingKeys === true || group.keys.some((key) => {
			return opts.preMutationErrorsByKey?.get(String(key)) !== void 0;
		});
		const { capabilities } = getHelpers(this.knex);
		if (!capabilities.supportsJsonBatchUpdate() || isRefused) return null;
		const fieldNames = Object.keys(group.data).filter((field) => {
			return field !== collectionSchema.primary;
		});
		if (fieldNames.length === 0) return null;
		return fieldNames.every((field) => {
			const fieldType = collectionSchema.fields[field]?.type;
			const value = group.data[field];
			return !aliases.includes(field) && fieldType !== void 0 && capabilities.jsonBatchUpdateTypes().has(fieldType) && (typeof value !== "object" || value === null || value instanceof Date);
		}) ? JSON.stringify(fieldNames.sort()) : null;
	}
	/**
	* Apply a run `splitBatchRuns` cut: one `batchUpdate` statement per chunk for
	* every row, then their activity and revisions in one pass.
	*
	* The groups are prepared in the caller's order, and one refused there throws
	* once the groups before it are written, as `applyUpdateGroup` would.
	*/
	async applyUpdateBatch(groupRun, aliases, opts, nestedActionEvents) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const fields = Object.keys(this.schema.collections[this.collection].fields);
		const payloadService = new PayloadService(this.collection, {
			accountability: this.accountability,
			knex: this.knex,
			schema: this.schema,
			nested: this.nested
		});
		const preparedGroups = [];
		let prepareError = null;
		for (const group of groupRun) try {
			const payloadWithPresets = group.data;
			const payloadWithTypeCasting = await payloadService.processValues("update", pick(payloadWithPresets, without(fields, primaryKeyField, ...aliases)));
			preparedGroups.push({
				group,
				payloadWithPresets,
				payloadWithTypeCasting
			});
		} catch (error) {
			prepareError = error;
			break;
		}
		const fieldSchemas = this.schema.collections[this.collection].fields;
		const groupBatchValues = preparedGroups.map(({ payloadWithTypeCasting }) => {
			return Object.fromEntries(Object.entries(payloadWithTypeCasting).filter(([, value]) => value !== void 0).map(([field, value]) => {
				const fieldType = fieldSchemas[field]?.type;
				return typeof value === "number" && fieldType !== void 0 && BATCH_TEXT_FIELD_TYPES.has(fieldType) ? [field, String(value)] : [field, value];
			}));
		});
		const batchRows = preparedGroups.flatMap(({ group }, index) => {
			return group.keys.map((key) => {
				return {
					...groupBatchValues[index],
					[primaryKeyField]: key
				};
			});
		});
		const columnSets = new Set(groupBatchValues.map((batchValues) => {
			return JSON.stringify(Object.keys(batchValues).sort());
		}));
		let wroteBatch = false;
		if (columnSets.size === 1 && !columnSets.has("[]") && batchRows.every((batchRow) => {
			return Object.values(batchRow).every((value) => {
				return typeof value !== "object" || value === null || value instanceof Date && !Number.isNaN(value.getTime());
			});
		})) wroteBatch = await this.knex.batchUpdate(this.collection, batchRows, primaryKeyField, { mode: "json" }).then(() => true, async (error) => {
			if (isUniqueViolation(error)) return false;
			throw await translateDatabaseError(error, {}, this.knex, {
				collection: this.collection,
				operation: "update"
			});
		});
		if (!wroteBatch) {
			const appliedGroups = [];
			for (const { group } of preparedGroups) appliedGroups.push(await this.applyUpdateGroup(group, aliases, opts, nestedActionEvents));
			if (prepareError !== null) throw prepareError;
			return appliedGroups;
		}
		await transaction(this.knex, async (trx) => {
			await this.recordUpdatedRows(trx, preparedGroups.flatMap(({ group, payloadWithTypeCasting }) => {
				return [...group.keys].sort().map((key) => {
					return {
						key,
						payload: payloadWithTypeCasting
					};
				});
			}), [], opts, nestedActionEvents);
		}, opts.mutationTracker.snapshot());
		if (prepareError !== null) throw prepareError;
		return preparedGroups.map(({ group, payloadWithPresets }) => {
			return {
				data: payloadWithPresets,
				keys: group.keys
			};
		});
	}
	/**
	* Save the activity of the updated rows, one per row, and, where the
	* collection tracks them, a revision per row its payload changed, the first
	* one parenting `childrenRevisions`.
	*/
	async recordUpdatedRows(trx, updatedRows, childrenRevisions, opts, nestedActionEvents) {
		const holdActionEvent = (actionEvent) => {
			nestedActionEvents.push(actionEvent);
		};
		const { ActivityService } = await import("./activity.js");
		const { RevisionsService } = await import("./revisions.js");
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const collectionAccountability = this.schema.collections[this.collection].accountability;
		if (this.accountability && collectionAccountability !== null) {
			const activity = await new ActivityService({
				knex: trx,
				schema: this.schema
			}).createMany(updatedRows.map(({ key }) => {
				return {
					action: Action.UPDATE,
					user: this.accountability.user,
					collection: this.collection,
					ip: this.accountability.ip,
					user_agent: this.accountability.userAgent,
					origin: this.accountability.origin,
					item: key
				};
			}), {
				bypassLimits: true,
				bypassEmitAction: holdActionEvent
			});
			if (collectionAccountability === "all") {
				const snapshots = await new ItemsService(this.collection, {
					knex: trx,
					schema: this.schema
				}).readMany(updatedRows.map(({ key }) => key), {}, { emitEvents: false });
				const snapshotJsonByKey = /* @__PURE__ */ new Map();
				for (const snapshot of snapshots) snapshotJsonByKey.set(String(snapshot[primaryKeyField]), JSON.stringify(snapshot));
				const payloadService = new PayloadService(this.collection, {
					accountability: this.accountability,
					knex: trx,
					schema: this.schema,
					nested: this.nested
				});
				const revisionsService = new RevisionsService({
					knex: trx,
					schema: this.schema
				});
				const revisions = (await Promise.all(activity.map(async (activity$1, index) => {
					const updatedRow = updatedRows[index];
					return {
						activity: activity$1,
						collection: this.collection,
						item: updatedRow.key,
						data: snapshotJsonByKey.get(String(updatedRow.key)),
						delta: await payloadService.prepareDelta(updatedRow.payload)
					};
				}))).filter((revision) => revision.delta);
				const revisionIDs = await revisionsService.createMany(revisions, { bypassEmitAction: holdActionEvent });
				for (let i = 0; i < revisionIDs.length; i++) {
					const revisionID = revisionIDs[i];
					if (opts.onRevisionCreate) opts.onRevisionCreate(revisionID, revisions[i].item);
					if (i === 0) {
						if (childrenRevisions.length > 0) await revisionsService.updateMany(childrenRevisions, { parent: revisionID }, { bypassEmitAction: holdActionEvent });
					}
				}
			}
		}
	}
	/**
	* Upsert a single item.
	*
	* Uses `this.upsertMany` under the hood, refusing by default a row an update
	* hook adds, as `updateOne` does.
	*/
	async upsertOne(payload, opts) {
		const [primaryKey] = await this.upsertMany([payload], {
			...opts,
			refuseHookAddedRows: opts?.refuseHookAddedRows ?? true
		});
		return primaryKey;
	}
	/**
	* Upsert many items.
	*
	* Payloads go in runs, a run ending where a payload repeats a key the run
	* already holds. Per run: one existence read, then one `updateGroups` for the
	* keys it found and one `createMany` for the rest, so the updates write before
	* the creates. A repeated key starts a new run, which reads the row the run
	* before wrote, like the raw `INSERT … ON CONFLICT` of each payload in turn.
	*/
	async upsertMany(payloads, opts = {}) {
		if (!opts.mutationTracker) opts.mutationTracker = this.createMutationTracker();
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const mutationBatching = resolveMutationBatching(opts);
		if (mutationBatching === "disableBatching" && !opts.bypassLimits) this.createMutationTracker(opts.mutationTracker.getCount()).trackMutations(payloads.length);
		const inputKeys = payloads.flatMap((payload) => {
			const key = payload[primaryKeyField];
			return isPrimaryKey(key) ? [key] : [];
		});
		validateKeys(this.schema, this.collection, primaryKeyField, payloads.flatMap((payload) => {
			const key = payload[primaryKeyField];
			return isMissingPrimaryKey(key) ? [] : [key];
		}));
		const oldScopedCacheSnapshot = await this.scopedCache.snapshot(inputKeys);
		const scopedCacheHookDeclarations = createScopedCacheHookDeclarations(this.schema);
		const inputKeyNames = new Set(inputKeys.map((key) => {
			return this.primaryKeyNameOf(key);
		}));
		const changedTakenOverKeys = () => {
			return this.changedTakenOverKeys(scopedCacheHookDeclarations);
		};
		const takeoverUndeclaredAmong = (takenOverKeys$1) => {
			const declaredKeyNames = this.purgeDeclaredKeyNames(scopedCacheHookDeclarations);
			return takenOverKeys$1.some((takenOverKey) => {
				const keyName = this.primaryKeyNameOf(takenOverKey);
				return !inputKeyNames.has(keyName) && !declaredKeyNames.has(keyName);
			});
		};
		let responseCacheFlushDeferred = false;
		const flushDeferredResponseCache = async () => {
			if (!responseCacheFlushDeferred) return;
			try {
				await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
			} catch (error) {
				useLogger().error(error, oneLine`[cache] the response-cache flush a batch held until its
						transaction settled failed: ${error}`);
			}
		};
		const { primaryKeys, hookAddedKeys, hookAddedSnapshots, payloadActionEvents, runWrittenKeyNames } = await transaction(this.knex, async (knex) => {
			const service = this.fork({ knex });
			const primaryKeys$1 = [];
			const hookAddedKeys$1 = [];
			const hookAddedSnapshots$1 = [];
			const payloadActionEvents$1 = [];
			const runWrittenKeyNames$1 = /* @__PURE__ */ new Set();
			let userIntegrityCheckFlags = UserIntegrityCheckFlag.None;
			const childOpts = {
				...opts || {},
				autoPurgeCache: false,
				bypassEmitAction: (actionEvent) => {
					payloadActionEvents$1.push(actionEvent);
				},
				refuseHookAddedRows: opts.refuseHookAddedRows ?? false,
				scopedCacheHookDeclarations,
				onHookAddedRows: (addedKeys, addedSnapshot) => {
					for (const addedKey of addedKeys) hookAddedKeys$1.push(addedKey);
					hookAddedSnapshots$1.push(addedSnapshot);
				},
				onResponseCacheFlushDeferred: () => {
					responseCacheFlushDeferred = true;
				},
				onRequireUserIntegrityCheck: (flags) => {
					userIntegrityCheckFlags |= flags;
				}
			};
			const upsertRuns = mutationBatching === "disableBatching" ? payloads.map((payload) => [payload]) : service.upsertRunsOf(payloads);
			for (const run of upsertRuns) {
				const runOffset = primaryKeys$1.length;
				const runOpts = {
					...childOpts,
					onRevisionCreate: opts.onRevisionCreate && ((revision, item, payloadIndex) => {
						opts.onRevisionCreate(revision, item, payloadIndex === void 0 ? void 0 : runOffset + payloadIndex);
					}),
					nestedOfPayloads: opts.nestedOfPayloads?.slice(runOffset, runOffset + run.length)
				};
				const takeoverCountBefore = scopedCacheHookDeclarations.takenOverKeys.size;
				const runKeys = await service.upsertRun(run, runOpts);
				const runTakenOverNames = new Set(this.takenOverKeysOf(scopedCacheHookDeclarations, takeoverCountBefore).map((takenOverKey) => this.primaryKeyNameOf(takenOverKey)));
				for (const primaryKey of runKeys) {
					primaryKeys$1.push(primaryKey);
					if (primaryKey !== null && primaryKey !== void 0 && !runTakenOverNames.has(this.primaryKeyNameOf(primaryKey))) runWrittenKeyNames$1.add(this.primaryKeyNameOf(primaryKey));
				}
			}
			if (userIntegrityCheckFlags) if (opts.onRequireUserIntegrityCheck) opts.onRequireUserIntegrityCheck(userIntegrityCheckFlags);
			else await validateUserCountIntegrity({
				flags: userIntegrityCheckFlags,
				knex
			});
			return {
				primaryKeys: primaryKeys$1,
				hookAddedKeys: hookAddedKeys$1,
				hookAddedSnapshots: hookAddedSnapshots$1,
				payloadActionEvents: payloadActionEvents$1,
				runWrittenKeyNames: runWrittenKeyNames$1
			};
		}, opts.mutationTracker.snapshot()).catch(async (error) => {
			await flushDeferredResponseCache();
			if (!shouldClearCache(this.cache, opts, this.collection)) throw error;
			const takenOverKeys$1 = changedTakenOverKeys();
			if (this.knex.isTransaction) await this.scopedCache.purge(null, scopedCacheHookDeclarations, [], { includeBareFingerprint: opts.purgeBareFingerprint !== false });
			else if (takenOverKeys$1.length > 0) await this.purgeUpdatedScopedCache(takenOverKeys$1, oldScopedCacheSnapshot, scopedCacheHookDeclarations, opts, takeoverUndeclaredAmong(takenOverKeys$1));
			else await this.purgeDeclaredScopedCache(scopedCacheHookDeclarations, opts);
			throw error;
		});
		await flushDeferredResponseCache();
		const takenOverKeys = changedTakenOverKeys();
		const inertKeyNames = this.inertTakenOverKeyNames(scopedCacheHookDeclarations);
		const returnedKeys = primaryKeys.filter((key) => {
			return key !== null && key !== void 0;
		});
		const writtenKeys = returnedKeys.filter((key) => {
			const keyName = this.primaryKeyNameOf(key);
			return inputKeyNames.has(keyName) || runWrittenKeyNames.has(keyName) || !inertKeyNames.has(keyName);
		});
		const nothingWrittenOrDeclared = returnedKeys.length > 0 && returnedKeys.length === primaryKeys.length && writtenKeys.length === 0 && hookAddedKeys.length === 0 && takenOverKeys.length === 0 && scopedCacheHookDeclarations.purgeFingerprints.length === 0;
		if (shouldClearCache(this.cache, opts, this.collection) && !nothingWrittenOrDeclared) {
			const newScopedCacheSnapshot = await this.scopedCache.snapshot(writtenKeys.concat(hookAddedKeys, takenOverKeys)).catch(() => null);
			const oldSnapshots = [oldScopedCacheSnapshot, ...hookAddedSnapshots];
			const oldScopedCacheRows = {
				canResolveSlicesFromRows: oldSnapshots.every((oldSnapshot) => {
					return oldSnapshot.canResolveSlicesFromRows;
				}),
				rows: oldSnapshots.flatMap((oldSnapshot) => oldSnapshot.rows)
			};
			const scopedCacheFingerprints = takeoverUndeclaredAmong(takenOverKeys) ? null : scopedCacheMutatedFingerprints(oldScopedCacheRows, newScopedCacheSnapshot);
			await this.scopedCache.purge(scopedCacheFingerprints, scopedCacheHookDeclarations, [], {
				includeBareFingerprint: opts.purgeBareFingerprint !== false,
				rows: scopedCacheFingerprints === null || newScopedCacheSnapshot === null ? void 0 : scopedCacheUpdatedRows(oldScopedCacheRows, newScopedCacheSnapshot)
			});
		}
		await emitActionEvents(payloadActionEvents, opts);
		return primaryKeys;
	}
	/**
	* Splits upsert payloads where one repeats a key its run already holds, so
	* no run sends `updateGroups` or `createMany` a row twice.
	*
	* A payload nesting rows, naming a row through a self relation (its key
	* alone included), or setting an o2m alias in any form, upserts in a run of
	* its own, in payload order: a run writes its rows of one kind together,
	* under `minimizeMutations` its updates before its creates, so a row it
	* names, or a row its nested rows point back at through any number of
	* collections, may not exist yet, a row a nested write creates would be
	* created again, and of two payloads naming one child by key the first would
	* keep it, where the last does in payload order.
	*
	* An m2o record a run may create along with its rows stays in the run:
	* `{ tag: { name: 'x' } }` carries no key, so no other payload can name it or
	* create it again, and it names no row of this collection and nests none.
	* Its collection's filter hooks then see the run's records together, before
	* any is written, as a `createMany` hook does, and so do this collection's:
	* a hook taking a stored row over by its unique fields, where each payload
	* used to run alone, now meets two equal records in one call. Only the
	* fields the payload carries are checked, so a preset or hook setting a
	* field that names a row of the run may see that row written after the
	* record.
	*
	* So does an m2o record holding its key alone, `{ tag: { id: 7 } }`: it
	* names its row as the bare key `7` does, and carries no field another
	* payload could overwrite. The run's nested records are upserted once per
	* key, so two payloads naming a missing row create it once. A run never
	* holds a key-only and a keyless record of one collection: the keyless one
	* may be given the key the other names, under `minimizeMutations` in the
	* same insert or ahead of it. A payload holding both runs alone.
	*/
	upsertRunsOf(payloads) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const nestingFields = /* @__PURE__ */ new Set();
		const selfRelationFields = /* @__PURE__ */ new Set();
		const childrenFields = /* @__PURE__ */ new Set();
		const recordCollections = /* @__PURE__ */ new Map();
		for (const relation of this.schema.relations) {
			if (relation.collection === this.collection) {
				nestingFields.add(relation.field);
				if (relation.related_collection === this.collection || relation.meta?.one_allowed_collections?.includes(this.collection)) selfRelationFields.add(relation.field);
				else if (relation.related_collection) recordCollections.set(relation.field, relation.related_collection);
			}
			if (relation.related_collection === this.collection && relation.meta?.one_field) {
				nestingFields.add(relation.meta.one_field);
				childrenFields.add(relation.meta.one_field);
			}
		}
		const namesThisCollection = (recordCollection, recordField) => {
			return this.schema.relations.some((relation) => {
				return relation.collection === recordCollection && relation.field === recordField && (relation.related_collection === this.collection || relation.meta?.one_allowed_collections?.includes(this.collection));
			});
		};
		const isKeylessFlatRecord = (field, record) => {
			const recordCollection = recordCollections.get(field);
			if (recordCollection === void 0) return false;
			const { primary } = this.schema.collections[recordCollection];
			return isMissingPrimaryKey(record[primary]) && Object.entries(record).every(([recordField, value]) => {
				return !isPlainObject(value) && !Array.isArray(value) && !namesThisCollection(recordCollection, recordField);
			});
		};
		const isKeyOnlyRecord = (field, record) => {
			const recordCollection = recordCollections.get(field);
			if (recordCollection === void 0) return false;
			const { primary } = this.schema.collections[recordCollection];
			const recordFields = Object.keys(record);
			return recordFields.length === 1 && recordFields[0] === primary && !isMissingPrimaryKey(record[primary]) && !isPlainObject(record[primary]);
		};
		const runsAlone = (payload) => {
			return [...nestingFields].some((field) => {
				const value = payload[field];
				return isPlainObject(value) && !isKeylessFlatRecord(field, value) && !isKeyOnlyRecord(field, value) || Array.isArray(value) && value.some(isPlainObject);
			}) || [...childrenFields].some((field) => {
				return payload[field] !== void 0;
			}) || [...selfRelationFields].some((field) => {
				return payload[field] !== void 0 && payload[field] !== null;
			});
		};
		const recordKindsOf = (payload) => {
			const recordKinds = /* @__PURE__ */ new Map();
			for (const [field, recordCollection] of recordCollections) {
				const value = payload[field];
				if (isPlainObject(value)) {
					const keyOnly = isKeyOnlyRecord(field, value);
					if (recordKinds.get(recordCollection) === !keyOnly) return null;
					recordKinds.set(recordCollection, keyOnly);
				}
			}
			return recordKinds;
		};
		const upsertRuns = [];
		let currentRun = [];
		let runKeyNames = /* @__PURE__ */ new Set();
		let runRecordKinds = /* @__PURE__ */ new Map();
		for (const payload of payloads) {
			const recordKinds = recordKindsOf(payload);
			if (recordKinds === null || runsAlone(payload)) {
				if (currentRun.length > 0) upsertRuns.push(currentRun);
				upsertRuns.push([payload]);
				currentRun = [];
				runKeyNames = /* @__PURE__ */ new Set();
				runRecordKinds = /* @__PURE__ */ new Map();
				continue;
			}
			const primaryKey = payload[primaryKeyField];
			const keyName = isMissingPrimaryKey(primaryKey) ? null : this.primaryKeyNameOf(primaryKey);
			const mixesRecordKinds = [...recordKinds].some(([collection, keyOnly]) => {
				return runRecordKinds.has(collection) && runRecordKinds.get(collection) !== keyOnly;
			});
			if (keyName !== null && runKeyNames.has(keyName) || mixesRecordKinds) {
				upsertRuns.push(currentRun);
				currentRun = [];
				runKeyNames = /* @__PURE__ */ new Set();
				runRecordKinds = /* @__PURE__ */ new Map();
			}
			currentRun.push(payload);
			if (keyName !== null) runKeyNames.add(keyName);
			for (const [collection, keyOnly] of recordKinds) runRecordKinds.set(collection, keyOnly);
		}
		if (currentRun.length > 0) upsertRuns.push(currentRun);
		return upsertRuns;
	}
	/**
	* Upserts a run holding each key once: one read tells which keys exist, those
	* are updated in one `updateGroups`, the others created in one `createMany`.
	* Answers one key per payload, in the run's order.
	*
	* Keys are matched as the read returns them: under a case-insensitive key
	* (MariaDB `_ci`, Postgres `citext`) `'ABC'` misses a stored `'abc'`, and
	* its create fails on the duplicate key.
	*
	* A row an update hook adds is updated only if it existed before the run:
	* the hook sees the found keys, never the ones the run creates. An upsert
	* hook seeing the whole run could allow it.
	*
	* `preserveMutationOrder`, the default, writes the payloads in their order,
	* each row of consecutive updates or creates in one write. `minimizeMutations`
	* writes every update, then every create, so a unique value an update frees can
	* go to a create of the same run: `[{ id: 2, code: 'A' }, { id: 1, code: 'B' }]`,
	* row 1 holding `'A'`, writes both, where the order sent refuses the create.
	*/
	async upsertRun(upsertRun, opts) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const sentKeys = upsertRun.flatMap((payload) => {
			const primaryKey = payload[primaryKeyField];
			return isMissingPrimaryKey(primaryKey) ? [] : [primaryKey];
		});
		const { fields } = this.schema.collections[this.collection];
		const writesUniqueColumn = upsertRun.some((payload) => {
			return Object.keys(payload).some((field) => {
				return field !== primaryKeyField && fields[field]?.inUniqueIndex;
			});
		});
		const existingKeyNames = /* @__PURE__ */ new Set();
		for (const keyChunk of chunk(sentKeys, UPSERT_PROBE_CHUNK_SIZE)) {
			const existenceRead = this.knex.select(primaryKeyField).from(this.collection).whereIn(primaryKeyField, keyChunk);
			const { capabilities } = getHelpers(this.knex);
			if (capabilities.supportsRowLocks()) if (capabilities.supportsNoKeyUpdateLock() && !writesUniqueColumn) existenceRead.forNoKeyUpdate();
			else existenceRead.forUpdate();
			const existingRows = await existenceRead;
			for (const existingRow of existingRows) existingKeyNames.add(this.primaryKeyNameOf(existingRow[primaryKeyField]));
		}
		const preservesOrder = resolveMutationBatching(opts) === "preserveMutationOrder";
		const upsertSegments = preservesOrder ? [] : [{
			updating: true,
			indexes: []
		}, {
			updating: false,
			indexes: []
		}];
		for (const [index, payload] of upsertRun.entries()) {
			const primaryKey = payload[primaryKeyField];
			const updating = !isMissingPrimaryKey(primaryKey) && existingKeyNames.has(this.primaryKeyNameOf(primaryKey));
			const upsertSegment = preservesOrder ? upsertSegments.at(-1) : upsertSegments.find((segment) => segment.updating === updating);
			if (upsertSegment?.updating === updating) upsertSegment.indexes.push(index);
			else upsertSegments.push({
				updating,
				indexes: [index]
			});
		}
		const upsertedKeys = [];
		const runRevisions = [];
		const writeOpts = opts.onRevisionCreate ? {
			...opts,
			onRevisionCreate: (revision, item) => {
				runRevisions.push({
					revision,
					item
				});
			}
		} : opts;
		const nestedOf = (index) => {
			return opts.nestedOfPayloads?.[index] ?? this.nested;
		};
		for (const { updating, indexes: segmentIndexes } of upsertSegments) {
			const nestedRuns = [];
			for (const index of segmentIndexes) {
				const nestedRun = preservesOrder ? nestedRuns.at(-1) : nestedRuns.find((run) => isEqual(nestedOf(run[0]), nestedOf(index)));
				if (nestedRun && isEqual(nestedOf(nestedRun[0]), nestedOf(index))) nestedRun.push(index);
				else nestedRuns.push([index]);
			}
			for (const indexes of nestedRuns) {
				const nestedService = isEqual(nestedOf(indexes[0]), this.nested) ? this : this.fork({ nested: nestedOf(indexes[0]) });
				const segmentKeys = updating ? await nestedService.updateGroups(indexes.map((index) => {
					return {
						data: omit(upsertRun[index], primaryKeyField),
						keys: [upsertRun[index][primaryKeyField]]
					};
				}), writeOpts) : await nestedService.createMany(indexes.map((index) => upsertRun[index]), writeOpts);
				for (const [segmentIndex, segmentKey] of segmentKeys.entries()) upsertedKeys[indexes[segmentIndex]] = segmentKey;
			}
		}
		if (opts.onRevisionCreate) {
			const payloadIndexOfKeyNames = /* @__PURE__ */ new Map();
			for (const [payloadIndex, upsertedKey] of upsertedKeys.entries()) if (!isMissingPrimaryKey(upsertedKey)) payloadIndexOfKeyNames.set(this.primaryKeyNameOf(upsertedKey), payloadIndex);
			for (const { revision, item } of runRevisions) opts.onRevisionCreate(revision, item, payloadIndexOfKeyNames.get(this.primaryKeyNameOf(item)));
		}
		return upsertedKeys;
	}
	/**
	* Delete multiple items by query.
	*
	* Uses `this.deleteMany` under the hood.
	*/
	async deleteByQuery(query, opts) {
		const keys = await this.getKeysByQuery(query, { emitEvents: opts?.emitEvents ?? true });
		const primaryKeyField = this.schema.collections[this.collection].primary;
		validateKeys(this.schema, this.collection, primaryKeyField, keys);
		return keys.length ? await this.deleteMany(keys, {
			...opts,
			keysFromQuery: true
		}) : [];
	}
	/**
	* Delete a single item by primary key.
	*
	* Uses `this.deleteMany` under the hood.
	*/
	async deleteOne(key, opts) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		validateKeys(this.schema, this.collection, primaryKeyField, key);
		await this.deleteMany([key], opts);
		return key;
	}
	/**
	* Refuses with a 404 the first of `keys` no row holds, read through `knex`
	* so that a write's transaction sees its own rows. A row matches a key by
	* its spelling: a `citext` or `char(n)` key the row stores spelled otherwise
	* (`'Abc'`, `'abc  '` for `'abc'`) counts as no row's.
	*/
	async refuseKeysNoRowHolds(keys, knex) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const heldRows = await knex.select(primaryKeyField).from(this.collection).whereIn(primaryKeyField, keys);
		const heldKeyNames = new Set(heldRows.map((heldRow) => {
			return this.primaryKeyNameOf(heldRow[primaryKeyField]);
		}));
		const missingKey = keys.find((key) => {
			return !heldKeyNames.has(this.primaryKeyNameOf(key));
		});
		if (missingKey !== void 0) throw new ItemNotFoundError({
			collection: this.collection,
			primaryKey: missingKey
		});
	}
	/**
	* An admin reaches every item, so a key no row holds is a 404 for them. For
	* anyone else the permissions decide, and a missing item stays as forbidden
	* as a hidden one.
	*/
	async refuseMissingKeyForAdmin(key) {
		if (this.accountability?.admin !== true) return;
		const primaryKeyField = this.schema.collections[this.collection].primary;
		if (!await this.knex.select(primaryKeyField).from(this.collection).where(primaryKeyField, key).first()) throw new ItemNotFoundError({
			collection: this.collection,
			primaryKey: key
		});
	}
	/**
	* Delete the rows `keys` name. An admin reaches every row, so a key no row
	* holds is a 404 for them, as it is for deleteOne. It is told off the
	* delete's count, so a delete reaching every key reads nothing more; the
	* delete runs under a savepoint so that, on a shortfall, the rows come back
	* to be read for the key none holds. Keys a query resolved were not named
	* by the caller, so one another delete took meanwhile is skipped. A postgres
	* `DO INSTEAD` rule on the table answers with its own statement's count,
	* which is trusted as the delete's.
	*/
	async deleteKeyRows(keys, trx, keysFromQuery) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		if (this.accountability?.admin !== true) {
			await trx(this.collection).whereIn(primaryKeyField, keys).delete();
			return;
		}
		const keyNames = new Set(keys.map((key) => this.primaryKeyNameOf(key)));
		const savepoint = await trx.transaction();
		let deletedCount;
		try {
			deletedCount = await savepoint(this.collection).whereIn(primaryKeyField, keys).delete();
		} catch (error) {
			await savepoint.rollback();
			throw error;
		}
		if (deletedCount >= keyNames.size) {
			await savepoint.commit();
			return;
		}
		const keptRows = await savepoint.select(primaryKeyField).from(this.collection).whereIn(primaryKeyField, keys);
		if (keysFromQuery && keptRows.length === 0) {
			await savepoint.commit();
			return;
		}
		await savepoint.rollback();
		const heldRows = await trx.select(primaryKeyField).from(this.collection).whereIn(primaryKeyField, keys);
		const heldKeyNames = new Set(heldRows.map((heldRow) => {
			return this.primaryKeyNameOf(heldRow[primaryKeyField]);
		}));
		const missingKey = keys.find((key) => {
			return !heldKeyNames.has(this.primaryKeyNameOf(key));
		});
		if (missingKey === void 0) throw new InvalidPayloadError({ reason: `"${this.collection}" deleted ${deletedCount} of the ${keyNames.size} rows named: a rule or trigger on the table kept the others` });
		throw new ItemNotFoundError({
			collection: this.collection,
			primaryKey: missingKey
		});
	}
	/**
	* The old slices of the rows `onDeleteRows` names outside this collection,
	* read on the delete's transaction before the delete: one snapshot per
	* collection, its rewritten keys kept for the re-read after the commit.
	*/
	async snapshotOnDeleteRows(onDeleteRows, trx) {
		if (onDeleteRows === null) return [];
		const changedCollections = new Set([...onDeleteRows.removedKeys.keys(), ...onDeleteRows.rewrittenKeys.keys()]);
		changedCollections.delete(this.collection);
		const onDeleteSnapshots = [];
		for (const changedCollection of changedCollections) {
			const rewrittenKeys = onDeleteRows.rewrittenKeys.get(changedCollection) ?? [];
			const collectionScopedCache = new ItemScopedCacheService(changedCollection, this.schema, trx, this.cache, this.accountability);
			onDeleteSnapshots.push({
				collection: changedCollection,
				rewrittenKeys,
				oldScopedCacheSnapshot: await collectionScopedCache.snapshot([...onDeleteRows.removedKeys.get(changedCollection) ?? [], ...rewrittenKeys])
			});
		}
		return onDeleteSnapshots;
	}
	async deleteMany(keys, opts = {}) {
		if (!opts.mutationTracker) opts.mutationTracker = this.createMutationTracker();
		if (!opts.bypassLimits) opts.mutationTracker.trackMutations(keys.length);
		const { ActivityService } = await import("./activity.js");
		const primaryKeyField = this.schema.collections[this.collection].primary;
		validateKeys(this.schema, this.collection, primaryKeyField, keys);
		const scopedCacheHookDeclarations = opts.scopedCacheHookDeclarations ?? createScopedCacheHookDeclarations(this.schema);
		const deleteEvent = this.eventScope === "items" ? ["items.delete", `${this.collection}.items.delete`] : `${this.eventScope}.delete`;
		const deletion = await transaction(this.knex, async (trx) => {
			const service = this.fork({ knex: trx });
			const nestedActionEvents = [];
			if ((opts.emitEvents !== false ? await emitter_default.emitFilter(deleteEvent, [...keys], { collection: this.collection }, {
				transaction: trx,
				database: trx,
				schema: this.schema,
				accountability: this.accountability,
				scopedCache: scopedCacheHookDeclarations.purgeHandleFor(this.collection)
			}) : keys) === null) {
				if (!opts.allowFilterCancel) throw new InvalidPayloadError({ reason: oneLine`
							A filter hook cancelled the deletion, but this operation
							requires it
						` });
				return null;
			}
			const onDeleteRows$1 = await service.scopedCache.rowsChangedByOnDelete(keys);
			const oldScopedCacheSnapshot$1 = await service.scopedCache.snapshot([
				...keys,
				...onDeleteRows$1?.removedKeys.get(this.collection) ?? [],
				...onDeleteRows$1?.rewrittenKeys.get(this.collection) ?? []
			]);
			const onDeleteSnapshots$1 = await this.snapshotOnDeleteRows(onDeleteRows$1, trx);
			if (this.accountability) await validateAccess({
				accountability: this.accountability,
				action: "delete",
				collection: this.collection,
				primaryKeys: keys
			}, {
				knex: trx,
				schema: this.schema
			});
			if (opts.preMutationError) throw opts.preMutationError;
			await this.validateKeysToDelete(keys, {
				...opts,
				bypassEmitAction: (actionEvent) => {
					nestedActionEvents.push(actionEvent);
				}
			}, trx);
			try {
				await this.deleteKeyRows(keys, trx, opts.keysFromQuery === true);
			} catch (err) {
				if (isDirectusError(err, ErrorCode.ItemNotFound)) throw err;
				throw await translateDatabaseError(err, {}, this.knex, {
					collection: this.collection,
					operation: "delete"
				});
			}
			if (opts.userIntegrityCheckFlags) if (opts.onRequireUserIntegrityCheck) opts.onRequireUserIntegrityCheck(opts.userIntegrityCheckFlags);
			else await validateUserCountIntegrity({
				flags: opts.userIntegrityCheckFlags,
				knex: trx
			});
			if (this.accountability && this.schema.collections[this.collection].accountability !== null) await new ActivityService({
				knex: trx,
				schema: this.schema
			}).createMany(keys.map((key) => ({
				action: Action.DELETE,
				user: this.accountability.user,
				collection: this.collection,
				ip: this.accountability.ip,
				user_agent: this.accountability.userAgent,
				origin: this.accountability.origin,
				item: key
			})), {
				bypassLimits: true,
				bypassEmitAction: (actionEvent) => {
					nestedActionEvents.push(actionEvent);
				}
			});
			return {
				onDeleteRows: onDeleteRows$1,
				oldScopedCacheSnapshot: oldScopedCacheSnapshot$1,
				onDeleteSnapshots: onDeleteSnapshots$1,
				nestedActionEvents
			};
		}, opts.mutationTracker.snapshot()).catch(async (error) => {
			if (scopedCacheHookDeclarations.purgeFingerprints.length > 0 && shouldClearCache(this.cache, opts, this.collection)) await this.scopedCache.purge([], scopedCacheHookDeclarations, [], { includeBareFingerprint: false });
			await this.purgeHookWrittenScopedCache([], scopedCacheHookDeclarations, opts);
			throw error;
		});
		if (deletion === null) {
			if (scopedCacheHookDeclarations.purgeFingerprints.length > 0 && shouldClearCache(this.cache, opts, this.collection)) await this.scopedCache.purge([], scopedCacheHookDeclarations, [], { includeBareFingerprint: false });
			return keys.map(() => null);
		}
		const { onDeleteRows, oldScopedCacheSnapshot, onDeleteSnapshots } = deletion;
		if (shouldClearCache(this.cache, opts, this.collection)) {
			const survivorScopedCacheSnapshot = await this.scopedCache.snapshot(onDeleteRows?.rewrittenKeys.get(this.collection) ?? []).catch(() => null);
			await this.scopedCache.purge(scopedCacheMutatedFingerprints(oldScopedCacheSnapshot, survivorScopedCacheSnapshot), scopedCacheHookDeclarations, onDeleteRows === null ? scopedCacheCollectionsChangedByOnDelete(this.schema, this.collection) : [], {
				includeBareFingerprint: opts.purgeBareFingerprint !== false,
				rows: scopedCacheWrittenRows(oldScopedCacheSnapshot, survivorScopedCacheSnapshot)
			});
			for (const onDeleteSnapshot of onDeleteSnapshots) {
				const collectionScopedCache = new ItemScopedCacheService(onDeleteSnapshot.collection, this.schema, this.knex, this.cache, this.accountability);
				const rewrittenScopedCacheSnapshot = await collectionScopedCache.snapshot(onDeleteSnapshot.rewrittenKeys).catch(() => null);
				await collectionScopedCache.purge(scopedCacheMutatedFingerprints(onDeleteSnapshot.oldScopedCacheSnapshot, rewrittenScopedCacheSnapshot), void 0, [], { rows: scopedCacheWrittenRows(onDeleteSnapshot.oldScopedCacheSnapshot, rewrittenScopedCacheSnapshot) });
			}
		}
		if (opts.emitEvents !== false) await emitActionEvents([{
			event: deleteEvent,
			meta: {
				payload: keys,
				keys,
				collection: this.collection
			},
			context: {
				database: database_default(),
				schema: this.schema,
				accountability: this.accountability
			}
		}, ...deletion.nestedActionEvents], opts);
		else await emitActionEvents(deletion.nestedActionEvents, opts);
		return keys;
	}
	/**
	* Read/treat collection as singleton.
	*/
	async readSingleton(query, opts) {
		query = clone(query);
		query.limit = 1;
		const records = await this.readByQuery(query, opts);
		const singletonMeta = readMeta(records) ?? { scopedCacheFingerprints: [] };
		const record = records[0];
		if (!record) {
			let fields = Object.entries(this.schema.collections[this.collection].fields);
			const defaults = {};
			if (query.fields && query.fields.includes("*") === false) fields = fields.filter(([name]) => {
				return query.fields.includes(name);
			});
			for (const [name, field] of fields) {
				if (this.schema.collections[this.collection].primary === name) {
					defaults[name] = null;
					continue;
				}
				if (field.defaultValue !== null) defaults[name] = field.defaultValue;
			}
			return withMeta(defaults, singletonMeta);
		}
		return withMeta(record, singletonMeta);
	}
	/**
	* Upsert/treat collection as singleton.
	*
	* Uses `this.createOne` / `this.updateOne` under the hood.
	*/
	async upsertSingleton(data, opts) {
		const primaryKeyField = this.schema.collections[this.collection].primary;
		const record = await this.knex.select(primaryKeyField).from(this.collection).limit(1).first();
		if (record) return await this.updateOne(record[primaryKeyField], data, opts);
		return await this.createOne(data, opts);
	}
};

//#endregion
export { ItemsService, emitActionEvents };