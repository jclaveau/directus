import { isEqual, isNil, isPlainObject } from "./lodash-es-used.js";
import { isValidUuid } from "./is-valid-uuid.js";

//#region src/utils/nested-row-changes.ts
function readRowList(sentList, isUpdate) {
	if (sentList === void 0) return [];
	if (!Array.isArray(sentList)) return null;
	const sentRows = sentList.map((sentRow) => {
		if (!isPlainObject(sentRow)) return null;
		const { id,...otherValues } = sentRow;
		if (isNil(id)) return isUpdate ? null : {
			row: otherValues,
			mustExist: false
		};
		return {
			row: { ...sentRow },
			mustExist: isUpdate
		};
	});
	return sentRows.includes(null) ? null : sentRows;
}
/**
* The rows an o2m payload sends, as a list of rows and keys or as
* `{ create, update, delete }`; null when it is neither.
*
* `['a', { kind: 'google' }]` →
* `[{ row: { id: 'a' }, mustExist: true },
* { row: { kind: 'google' }, mustExist: false }]`
*/
function readSentRows(nestedPayload) {
	if (nestedPayload === void 0) return [];
	if (Array.isArray(nestedPayload)) {
		const sentRows = nestedPayload.map((sentRow) => {
			return typeof sentRow === "string" || typeof sentRow === "number" ? [{
				row: { id: sentRow },
				mustExist: true
			}] : readRowList([sentRow], false);
		});
		return sentRows.includes(null) ? null : sentRows.flat();
	}
	if (!isPlainObject(nestedPayload)) return null;
	const { create, update, delete: removedIds = [] } = nestedPayload;
	const createdRows = readRowList(create, false);
	const updatedRows = readRowList(update, true);
	return createdRows === null || updatedRows === null || !Array.isArray(removedIds) ? null : [...createdRows, ...updatedRows];
}
/**
* The key an m2o field is written as: alone, or in `{ id }` as GraphQL nests it.
*
* `'ada'` → `'ada'`, `{ id: 'bob' }` → `'bob'`, `null` → `undefined`
*/
function readRelationKey(relationValue) {
	const relatedKey = typeof relationValue === "object" && relationValue !== null ? relationValue.id : relationValue;
	return typeof relatedKey === "string" ? relatedKey : void 0;
}
function isSameKey(leftKey, rightKey) {
	return String(leftKey).toLowerCase() === String(rightKey).toLowerCase();
}
function parseJson(jsonValue) {
	if (typeof jsonValue !== "string") return jsonValue;
	try {
		return JSON.parse(jsonValue);
	} catch {
		return jsonValue;
	}
}
/**
* Whether `sentValue` is what an export of `storedValue` holds: a date in any
* ISO form, a uuid in any case, a JSON value whatever its key order.
*/
function isSameValue(field, storedValue, sentValue) {
	if (field === void 0 || field.alias) return false;
	if (isNil(storedValue) || isNil(sentValue)) return isNil(storedValue) && isNil(sentValue);
	if (field.type === "json") return isEqual(parseJson(storedValue), parseJson(sentValue));
	if (field.type === "boolean") return Boolean(storedValue) === sentValue;
	if (field.type === "timestamp" || field.type === "dateTime") return new Date(storedValue).getTime() === new Date(sentValue).getTime();
	if (field.type === "uuid") return isSameKey(storedValue, isPlainObject(sentValue) && isEqual(Object.keys(sentValue), ["id"]) ? sentValue.id : sentValue);
	return String(storedValue) === String(sentValue);
}
/** The sent values their stored row doesn't hold */
function pickChangedValues(schema, collection, storedRow, sentRow) {
	const { fields } = schema.collections[collection];
	return Object.fromEntries(Object.entries(sentRow).filter(([fieldName, sentValue]) => {
		return !isSameValue(fields[fieldName], storedRow[fieldName], sentValue);
	}));
}
/**
* 247 C: an update reduced to the values one of its rows doesn't hold yet. A
* row stored nowhere keeps them all, for the service to refuse it.
*/
async function readChangedValues({ knex, schema }, collection, keys, data) {
	const rowIds = [...new Set(keys.map((key) => String(key).toLowerCase()))];
	if (!rowIds.every(isValidUuid)) return data;
	const storedRows = await knex.select("*").from(collection).whereIn("id", rowIds);
	if (storedRows.length < rowIds.length) return data;
	return Object.assign({}, ...storedRows.map((storedRow) => {
		return pickChangedValues(schema, collection, storedRow, data);
	}));
}

//#endregion
export { isSameKey, isSameValue, pickChangedValues, readChangedValues, readRelationKey, readSentRows };