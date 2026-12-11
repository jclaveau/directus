import type { Item } from '@directus/types';
import { findPrimaryEmail, findPrimaryIdentifier } from '@directus/utils';
import {
	createFieldsForbiddenError,
} from '../permissions/modules/process-ast/utils/validate-path/create-error.js';

/** The fields of directus_users computed from its emails and identities */
export const PRIMARY_IDENTITY_FIELDS = [
	'primary_email',
	'primary_identifier',
] as const;

export type PrimaryIdentityField = (typeof PRIMARY_IDENTITY_FIELDS)[number];

/** A nested read the computed fields are filled from, then dropped */
export type ComputedSource = {
	/** The o2m alias of directus_users read under the reader's permissions */
	aliasField: string;
	/** The fieldKey its rows are read under */
	fieldKey: string;
	/** The columns the computed fields read */
	rowFields: string[];
	/** 110 B: the columns a reader needs to be given the computed fields */
	neededFields: string[];
	computedFields: PrimaryIdentityField[];
};

const EMAIL_ROWS_KEY = '__primary_email_rows';
const IDENTITY_ROWS_KEY = '__primary_identity_rows';

export const COMPUTED_SOURCES: ComputedSource[] = [
	{
		aliasField: 'emails',
		fieldKey: EMAIL_ROWS_KEY,
		rowFields: ['id', 'address', 'primary', 'date_created'],
		neededFields: ['address', 'primary', 'date_created'],
		computedFields: ['primary_email', 'primary_identifier'],
	},
	{
		aliasField: 'identities',
		fieldKey: IDENTITY_ROWS_KEY,
		rowFields: ['id', 'kind', 'value', 'date_created'],
		neededFields: ['kind', 'value', 'date_created'],
		computedFields: ['primary_identifier'],
	},
];

export function isComputedSourceKey(fieldKey: string): boolean {
	return COMPUTED_SOURCES.some((source) => source.fieldKey === fieldKey);
}

type ChildNode = { type: string; name?: string; fieldKey: string };

/**
 * 110 B: refuses each of `askedFields` computed from a column of `source` out
 * of `readableRowFields`, or from rows when they are unreadable (null), as a
 * field the reader may not read: never a silent null.
 */
export function refuseUnreadableComputedFields(
	askedFields: PrimaryIdentityField[],
	source: ComputedSource,
	readableRowFields: string[] | null,
	queryPath: string[],
): void {
	const readsSource = readableRowFields !== null
		&& source.neededFields.every((neededField) => {
			return readableRowFields.includes(neededField);
		});

	const forbiddenFields = askedFields.filter((askedField) => {
		return !readsSource && source.computedFields.includes(askedField);
	});

	if (forbiddenFields.length > 0) {
		throw createFieldsForbiddenError(
			queryPath.join('.'),
			'directus_users',
			forbiddenFields,
		);
	}
}

export function isPrimaryIdentityField(
	fieldName: string,
): fieldName is PrimaryIdentityField {
	return (PRIMARY_IDENTITY_FIELDS as readonly string[]).includes(fieldName);
}

/**
 * Fills each computed field asked among `children` from the rows of
 * `COMPUTED_SOURCES`, then drops the rows. Rows the reader may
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
		const emailRows = item[EMAIL_ROWS_KEY] ?? [];
		const identityRows = item[IDENTITY_ROWS_KEY] ?? [];

		for (const child of computedChildren) {
			item[child.fieldKey] = child.name === 'primary_email'
				? findPrimaryEmail(emailRows)
				: findPrimaryIdentifier(emailRows, identityRows);
		}

		delete item[EMAIL_ROWS_KEY];
		delete item[IDENTITY_ROWS_KEY];
	}
}
