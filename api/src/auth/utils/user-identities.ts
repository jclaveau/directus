import type { Knex } from 'knex';
import type { UserIdentity } from '../../types/index.js';

export const IDENTITIES_COLLECTION = 'directus_user_identities';
export const EMAIL_IDENTITY_KIND = 'email';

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
		.andWhereRaw('LOWER(??) = ?', ['value', identityValue.toLowerCase()])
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
