import { InvalidQueryError } from '@directus/errors';
import type { Item } from '@directus/types';
import { findContactEmail, findPrimaryIdentifier } from '@directus/utils';
import {
	createFieldsForbiddenError,
} from '../permissions/modules/process-ast/utils/validate-path/create-error.js';

/** The fields of directus_users computed from its emails and identities */
export const COMPUTED_USER_FIELDS = [
	'contact_email',
	'primary_identifier',
] as const;

export type ComputedUserField = (typeof COMPUTED_USER_FIELDS)[number];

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
	computedFields: ComputedUserField[];
};

const EMAIL_ROWS_KEY = '__computed_contact_email_rows';
const IDENTITY_ROWS_KEY = '__computed_primary_identity_rows';

export const COMPUTED_SOURCES: ComputedSource[] = [
	{
		aliasField: 'emails',
		fieldKey: EMAIL_ROWS_KEY,
		rowFields: ['id', 'address', 'contact', 'date_created'],
		neededFields: ['address', 'contact', 'date_created'],
		computedFields: ['contact_email', 'primary_identifier'],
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
	askedFields: ComputedUserField[],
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

export function isComputedUserField(
	fieldName: string,
): fieldName is ComputedUserField {
	return (COMPUTED_USER_FIELDS as readonly string[]).includes(fieldName);
}

/**
 * The fields computed from a user's identities are filled after the read, so
 * no SQL clause can name them
 *
 * @throws InvalidQueryError naming the field
 */
export function refuseComputedUserField(
	collection: string,
	fieldName: string,
): void {
	if (collection !== 'directus_users' || !isComputedUserField(fieldName)) {
		return;
	}

	const fieldLabel = JSON.stringify(fieldName);
	const collectionLabel = JSON.stringify(collection);

	throw new InvalidQueryError({
		reason: `${fieldLabel} of ${collectionLabel} is computed after the read,`
			+ ` so it can't be filtered, sorted, grouped or aggregated`,
	});
}

/**
 * Fills each computed field asked among `children` from the rows of
 * `COMPUTED_SOURCES`, then drops the rows. Rows the reader may
 * not read are absent, so a user without any readable row gets null.
 */
export function fillComputedUserFields(
	children: ChildNode[],
	items: Item | Item[] | null,
): void {
	const computedChildren = children.filter((child) => {
		return child.type === 'field'
			&& child.name !== undefined
			&& isComputedUserField(child.name);
	});

	if (computedChildren.length === 0 || items === null) {
		return;
	}

	const itemList = Array.isArray(items)
		? items
		: [items];

	for (const userItem of itemList) {
		const emailRows = userItem[EMAIL_ROWS_KEY] ?? [];
		const identityRows = userItem[IDENTITY_ROWS_KEY] ?? [];

		for (const computedChild of computedChildren) {
			userItem[computedChild.fieldKey] = computedChild.name === 'contact_email'
				? findContactEmail(emailRows)
				: findPrimaryIdentifier(emailRows, identityRows);
		}

		delete userItem[EMAIL_ROWS_KEY];
		delete userItem[IDENTITY_ROWS_KEY];
	}
}
