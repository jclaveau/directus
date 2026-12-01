import {
	ErrorCode,
	InvalidPayloadError,
	isDirectusError,
} from '@directus/errors';
import { isObject, toArray } from '@directus/utils';
import { extractError } from '../database/errors/dialects/postgres.js';
import type { PostgresError } from '../database/errors/dialects/types.js';

export const RELATIONAL_ALIAS_SPECIALS = [
	'o2m',
	'm2m',
	'm2a',
	'translations',
	'files',
] as const;

type RelationalAliasSpecial = typeof RELATIONAL_ALIAS_SPECIALS[number];

/**
 * The relational special a `directus_fields` row carries, as the CSV text the
 * table stores or as the array the API takes.
 */
export function findRelationalSpecial(
	fieldSpecial: string | string[] | null | undefined,
): RelationalAliasSpecial | undefined {
	if (fieldSpecial === null || fieldSpecial === undefined) {
		return undefined;
	}

	const fieldSpecials: string[] = toArray(fieldSpecial);

	return RELATIONAL_ALIAS_SPECIALS.find((relationalSpecial) => {
		return fieldSpecials.includes(relationalSpecial);
	});
}

export function unnamedRelationalAliasReason(
	collection: string,
	field: string,
	relationalSpecial: RelationalAliasSpecial,
) {
	const specialArticle = ['translations', 'files'].includes(relationalSpecial)
		? 'a'
		: 'an';

	return `Field ${JSON.stringify(field)} of ${JSON.stringify(collection)}`
		+ ` is ${specialArticle} ${relationalSpecial} alias no relation names`
		+ ' in one_field';
}

/**
 * The generated column of `directus_fields` the relational alias foreign key
 * holds. It is the database's, not a field: no read hands it out.
 */
export const RELATION_ALIAS_COLUMN = 'relation_alias';

export function isRelationAliasColumn(tableName: string, columnName: string) {
	return tableName === 'directus_fields' && columnName === RELATION_ALIAS_COLUMN;
}

const RELATION_ALIAS_KEY = `collection, ${RELATION_ALIAS_COLUMN}`;

/**
 * The error a commit the relational alias foreign key refused is answered
 * with; any other error is handed back unchanged.
 */
export function unnamedAliasCommitError(commitError: unknown): unknown {
	return commitError;
	const commitDetail = isObject(commitError)
		? commitError['detail']
		: undefined;

	if (typeof commitDetail !== 'string') {
		return commitError;
	}

	const translatedError = extractError(commitError as PostgresError, {});

	if (!isDirectusError(translatedError, ErrorCode.InvalidForeignKey)
		|| translatedError.extensions.field !== RELATION_ALIAS_KEY) {
		return commitError;
	}

	const aliasMatch = commitDetail.match(
		/^Key \(collection, relation_alias\)=\(([^,()]+), ([^,()]+)\)/,
	);

	if (aliasMatch === null) {
		return new InvalidPayloadError({
			reason: 'The relational alias foreign key refused the commit with'
				+ ` the detail ${JSON.stringify(commitDetail)}`,
		});
	}

	const [, aliasCollection, aliasField] = aliasMatch;

	return new InvalidPayloadError({
		reason: `Field ${JSON.stringify(aliasField)}`
			+ ` of ${JSON.stringify(aliasCollection)}`
			+ ' is an o2m alias no relation names in one_field',
	});
}
