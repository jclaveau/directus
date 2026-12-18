import type { Knex } from 'knex';
import type { UserIdentity } from '../../types/index.js';

export const IDENTITIES_COLLECTION = 'directus_user_identities';
export const EMAIL_IDENTITY_KIND = 'email';

/**
 * The proof a mailed link left of its address: it verifies the address and
 * logs in to nothing.
 */
export const MAIL_LINK_IDENTITY_KIND = 'mail-link';

/**
 * The identity of that kind and value, case aside: the unique index on
 * `(kind, lower(value))` holds at most one.
 */
export async function fetchIdentityByKindValue(
	knex: Knex,
	identityKind: string,
	identityValue: string,
): Promise<UserIdentity | undefined> {
	return await knex
		.select<UserIdentity>('*')
		.from(IDENTITIES_COLLECTION)
		.where('kind', identityKind)
		// 83 A: the database folds both sides, as its unique-address check does
		.andWhereRaw('LOWER(??) = LOWER(?)', ['value', identityValue])
		.first();
}

export async function fetchIdentityById(
	knex: Knex,
	identityId: string,
): Promise<UserIdentity | undefined> {
	return await knex
		.select<UserIdentity>('*')
		.from(IDENTITIES_COLLECTION)
		.where('id', identityId)
		.first();
}
