import type { Item } from '@directus/types';
import { findPrimaryEmail, findPrimaryIdentifier } from '@directus/utils';

/** The fields of directus_users computed from its identities, no column each */
export const PRIMARY_IDENTITY_FIELDS = [
	'primary_email',
	'primary_identifier',
] as const;

/** The fieldKey of the identities read under the reader's permissions */
export const PRIMARY_IDENTITY_ROWS_KEY = '__primary_identity_rows';

/** The identity columns the computed fields read */
export const PRIMARY_IDENTITY_ROW_FIELDS = [
	'id',
	'kind',
	'value',
	'email',
	'primary',
	'date_created',
] as const;

type ChildNode = { type: string; name?: string; fieldKey: string };

const computeByField: Record<string, (rows: Item[]) => string | null> = {
	primary_email: findPrimaryEmail,
	primary_identifier: findPrimaryIdentifier,
};

export function isPrimaryIdentityField(fieldName: string): boolean {
	return (PRIMARY_IDENTITY_FIELDS as readonly string[]).includes(fieldName);
}

/**
 * Fills each computed field asked among `children` from the identity rows read
 * under `PRIMARY_IDENTITY_ROWS_KEY`, then drops the rows. Rows the reader may
 * not read are absent, so a user without any readable row gets null.
 */
export function fillPrimaryIdentityFields(
	children: ChildNode[],
	items: Item | Item[] | null,
): void {
	const computedChildren = children.filter((child) => {
		return child.type === 'field'
			&& child.name !== undefined
			&& isPrimaryIdentityField(child.name);
	});

	if (computedChildren.length === 0 || items === null) {
		return;
	}

	const itemList = Array.isArray(items)
		? items
		: [items];

	for (const item of itemList) {
		const identityRows = Array.isArray(item[PRIMARY_IDENTITY_ROWS_KEY])
			? item[PRIMARY_IDENTITY_ROWS_KEY]
			: [];

		for (const child of computedChildren) {
			item[child.fieldKey] = computeByField[child.name!]!(identityRows);
		}

		delete item[PRIMARY_IDENTITY_ROWS_KEY];
	}
}
