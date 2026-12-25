import type {
	FieldOverview,
	Item,
	PrimaryKey,
	SchemaOverview,
} from '@directus/types';
import type { Knex } from 'knex';
import { isValidUuid } from './is-valid-uuid.js';
import { isEqual, isNil, isPlainObject } from './lodash-es-used.js';

export type SentRow = {
	row: Partial<Item>;
	/** Named by its key alone, or as an update: never created */
	mustExist: boolean;
};

function readRowList(sentList: unknown, isUpdate: boolean): SentRow[] | null {
	if (sentList === undefined) {
		return [];
	}

	if (!Array.isArray(sentList)) {
		return null;
	}

	const sentRows = sentList.map((sentRow): SentRow | null => {
		if (!isPlainObject(sentRow)) {
			return null;
		}

		const { id, ...otherValues } = sentRow;

		if (isNil(id)) {
			return isUpdate
				? null
				: { row: otherValues, mustExist: false };
		}

		return { row: { ...sentRow }, mustExist: isUpdate };
	});

	return sentRows.includes(null)
		? null
		: sentRows as SentRow[];
}

/**
 * The rows an o2m payload sends, as a list of rows and keys or as
 * `{ create, update, delete }`; null when it is neither.
 *
 * `['a', { kind: 'google' }]` →
 * `[{ row: { id: 'a' }, mustExist: true },
 * { row: { kind: 'google' }, mustExist: false }]`
 */
export function readSentRows(nestedPayload: unknown): SentRow[] | null {
	if (nestedPayload === undefined) {
		return [];
	}

	if (Array.isArray(nestedPayload)) {
		const sentRows = nestedPayload.map((sentRow) => {
			return typeof sentRow === 'string' || typeof sentRow === 'number'
				? [{ row: { id: sentRow }, mustExist: true }]
				: readRowList([sentRow], false);
		});

		return sentRows.includes(null)
			? null
			: sentRows.flat() as SentRow[];
	}

	if (!isPlainObject(nestedPayload)) {
		return null;
	}

	const { create, update, delete: removedIds = [] }
		= nestedPayload as Record<string, unknown>;

	const createdRows = readRowList(create, false);
	const updatedRows = readRowList(update, true);

	return createdRows === null || updatedRows === null || !Array.isArray(removedIds)
		? null
		: [...createdRows, ...updatedRows];
}

/**
 * The key an m2o field is written as: alone, or in `{ id }` as GraphQL nests it.
 *
 * `'ada'` → `'ada'`, `{ id: 'bob' }` → `'bob'`, `null` → `undefined`
 */
export function readRelationKey(relationValue: unknown): string | undefined {
	const relatedKey = typeof relationValue === 'object' && relationValue !== null
		? (relationValue as { id?: unknown }).id
		: relationValue;

	return typeof relatedKey === 'string'
		? relatedKey
		: undefined;
}

export function isSameKey(leftKey: unknown, rightKey: unknown): boolean {
	return String(leftKey).toLowerCase() === String(rightKey).toLowerCase();
}

function parseJson(jsonValue: unknown): unknown {
	if (typeof jsonValue !== 'string') {
		return jsonValue;
	}

	try {
		return JSON.parse(jsonValue);
	}
	catch {
		// A driver reads a JSON string as its bare text
		return jsonValue;
	}
}

/**
 * Whether `sentValue` is what an export of `storedValue` holds: a date in any
 * ISO form, a uuid in any case, a JSON value whatever its key order.
 */
export function isSameValue(
	field: FieldOverview | undefined,
	storedValue: unknown,
	sentValue: unknown,
): boolean {
	if (field === undefined || field.alias) {
		return false;
	}

	if (isNil(storedValue) || isNil(sentValue)) {
		return isNil(storedValue) && isNil(sentValue);
	}

	if (field.type === 'json') {
		return isEqual(parseJson(storedValue), parseJson(sentValue));
	}

	// SQLite and MariaDB read 0 and 1
	if (field.type === 'boolean') {
		return Boolean(storedValue) === sentValue;
	}

	if (field.type === 'timestamp' || field.type === 'dateTime') {
		return new Date(storedValue as string).getTime()
			=== new Date(sentValue as string).getTime();
	}

	if (field.type === 'uuid') {
		// A relation read alone: `{ id }`
		const sentKey = isPlainObject(sentValue)
			&& isEqual(Object.keys(sentValue as object), ['id'])
			? (sentValue as { id: unknown }).id
			: sentValue;

		return isSameKey(storedValue, sentKey);
	}

	return String(storedValue) === String(sentValue);
}

/** The sent values their stored row doesn't hold */
export function pickChangedValues(
	schema: SchemaOverview,
	collection: string,
	storedRow: Partial<Item>,
	sentRow: Partial<Item>,
): Partial<Item> {
	const { fields } = schema.collections[collection]!;

	return Object.fromEntries(
		Object.entries(sentRow).filter(([fieldName, sentValue]) => {
			return !isSameValue(
				fields[fieldName],
				storedRow[fieldName],
				sentValue,
			);
		}),
	);
}

/**
 * 247 C: an update reduced to the values one of its rows doesn't hold yet. A
 * row stored nowhere keeps them all, for the service to refuse it.
 */
export async function readChangedValues(
	{ knex, schema }: { knex: Knex; schema: SchemaOverview },
	collection: string,
	keys: PrimaryKey[],
	data: Partial<Item>,
): Promise<Partial<Item>> {
	const rowIds = [...new Set(keys.map((key) => String(key).toLowerCase()))];

	// Postgres fails on an id that is no uuid
	if (!rowIds.every(isValidUuid)) {
		return data;
	}

	const storedRows: Partial<Item>[] = await knex
		.select('*')
		.from(collection)
		.whereIn('id', rowIds);

	if (storedRows.length < rowIds.length) {
		return data;
	}

	return Object.assign({}, ...storedRows.map((storedRow) => {
		return pickChangedValues(schema, collection, storedRow, data);
	}));
}
