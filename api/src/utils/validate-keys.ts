import { InvalidPayloadError } from '@directus/errors';
import { oneLine } from '@directus/utils';
import type { Item, PrimaryKey, SchemaOverview } from '@directus/types';
import { isValidUuid } from './is-valid-uuid.js';
import { isNil, isPlainObject } from './lodash-es-used.js';

/**
 * Validate keys based on its type
 */
export function validateKeys(
	schema: SchemaOverview,
	collection: string,
	keyField: string,
	keys: PrimaryKey | PrimaryKey[],
) {
	if (Array.isArray(keys)) {
		for (const key of keys) {
			validateKeys(schema, collection, keyField, key);
		}
	} else {
		const primaryKeyFieldType = schema.collections[collection]?.fields[keyField]?.type;

		if (primaryKeyFieldType === 'uuid' && !isValidUuid(String(keys))) {
			throw new InvalidPayloadError({
				reason: `Primary key of ${collection} must be a uuid instead of ${JSON.stringify(keys, null, 2)}`,
			});
		}
		else if (
			(primaryKeyFieldType === 'integer' || primaryKeyFieldType === 'bigInteger')
			&& !isIntegerKey(keys)
		) {
			throw new InvalidPayloadError({
				reason: `Primary key of ${collection} must be an integer instead of ${JSON.stringify(keys, null, 2)}`,
			});
		}
		// The uuid and integer checks above refuse a missing key already.
		else if (keys === undefined || keys === null) {
			throw new InvalidPayloadError({
				reason: oneLine`
					Primary key of ${JSON.stringify(collection)} must be a
					${JSON.stringify(primaryKeyFieldType)} instead of ${JSON.stringify(keys)}
				`,
			});
		}
	}
}

/**
 * Validate the user each written row names in `userField`: a key, or `{ id }` as
 * GraphQL nests it. A row naming none is left to the write.
 */
export function validateUserKeys(
	schema: SchemaOverview,
	writtenRows: readonly { user?: unknown; user_verified?: unknown }[],
	userField: 'user' | 'user_verified' = 'user',
): void {
	const userKeys = writtenRows
		.map(({ [userField]: user }) => {
			return isPlainObject(user)
				? (user as Partial<Item>)['id']
				: user;
		})
		.filter((userKey) => !isNil(userKey)) as PrimaryKey[];

	validateKeys(schema, 'directus_users', 'id', userKeys);
}

// A decimal spelling only: Number() also reads '', ' 5', '0x10' and '1e2'.
function isIntegerKey(key: PrimaryKey): boolean {
	return typeof key === 'number'
		? Number.isInteger(key)
		: /^[+-]?\d+$/.test(key);
}
