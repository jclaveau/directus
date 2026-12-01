import { oneLine } from '@directus/utils';
import { describe, expect, it } from 'vitest';
import {
	findRelationalSpecial,
	unnamedAliasCommitError,
	unnamedRelationalAliasReason,
} from './relational-alias.js';

describe('findRelationalSpecial', () => {
	it.each([
		{ fieldSpecial: 'cast-json,m2m', relationalSpecial: 'm2m' },
		{ fieldSpecial: ['files'], relationalSpecial: 'files' },
		{ fieldSpecial: 'alias,no-data', relationalSpecial: undefined },
		{ fieldSpecial: 'file', relationalSpecial: undefined },
		{ fieldSpecial: null, relationalSpecial: undefined },
		{ fieldSpecial: undefined, relationalSpecial: undefined },
	])(oneLine`
		reads $fieldSpecial as $relationalSpecial
	`, ({ fieldSpecial, relationalSpecial }) => {
		expect(findRelationalSpecial(fieldSpecial)).toBe(relationalSpecial);
	});
});

describe('unnamedRelationalAliasReason', () => {
	it('names a files alias with its article', () => {
		expect(unnamedRelationalAliasReason('pin_owner', 'photos', 'files')).toBe(
			'Field "photos" of "pin_owner" is a files alias no relation names'
			+ ' in one_field',
		);
	});
});

describe('unnamedAliasCommitError', () => {
	it('names the alias the relational alias foreign key refused', () => {
		expect(unnamedAliasCommitError({
			code: '23503',
			table: 'directus_fields',
			constraint: 'directus_fields_relation_alias_foreign',
			detail: 'Key (collection, relation_alias)=(inline_owner, owned_items)'
				+ ' is not present in table "directus_relations".',
		})).toMatchObject({
			status: 400,
			message: 'Invalid payload. Field "owned_items" of "inline_owner" is a'
				+ ' relational alias no relation names in one_field.',
		});
	});

	it('refuses a detail it cannot read, naming it', () => {
		expect(unnamedAliasCommitError({
			code: '23503',
			table: 'directus_fields',
			constraint: 'directus_fields_relation_alias_foreign',
			detail: 'Key (collection, relation_alias)=(inline_owner)'
				+ ' is not present in table "directus_relations".',
		})).toMatchObject({
			status: 400,
			message: 'Invalid payload. The relational alias foreign key refused'
				+ ' the commit with the detail "Key (collection, relation_alias)'
				+ '=(inline_owner) is not present in table \\"directus_relations\\".".',
		});
	});

	it('hands back a foreign key error on another field', () => {
		const otherKeyError = {
			code: '23503',
			table: 'pets',
			constraint: 'pets_owner_foreign',
			detail: 'Key (owner)=(3) is not present in table "owners".',
		};

		expect(unnamedAliasCommitError(otherKeyError)).toBe(otherKeyError);
	});

	it('hands back an error that is no foreign key error', () => {
		const unrelatedError = new Error('connection reset');

		expect(unnamedAliasCommitError(unrelatedError)).toBe(unrelatedError);
	});
});
