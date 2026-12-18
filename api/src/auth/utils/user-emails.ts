import type { UserEmail } from '@directus/types';
import type { Knex } from 'knex';
import { IDENTITIES_COLLECTION } from './user-identities.js';

export const EMAILS_COLLECTION = 'directus_user_emails';

/** An address row as the database returns it */
export type StoredUserEmail = Omit<UserEmail, 'user' | 'identities'> & {
	user: string;
};

/**
 * The row of that address, case aside: the unique index on `lower(address)`
 * holds at most one.
 */
export async function fetchEmailByAddress(
	knex: Knex,
	address: string,
): Promise<StoredUserEmail | undefined> {
	return await knex
		.select<StoredUserEmail>('*')
		.from(EMAILS_COLLECTION)
		// 83 A: the database folds both sides, as its unique-address check does
		.whereRaw('LOWER(??) = LOWER(?)', ['address', address])
		.first();
}

/**
 * An address is verified while an identity points at it: the SSO login or
 * the mailed link that proved it. A subquery of the identities proving the
 * address the outer query reads in that column.
 */
export function selectAddressProofs(
	knex: Knex,
	addressColumn = `${EMAILS_COLLECTION}.id`,
): Knex.QueryBuilder {
	return knex
		.select(1)
		.from(IDENTITIES_COLLECTION)
		.where(`${IDENTITIES_COLLECTION}.email`, knex.ref(addressColumn));
}

/** Whether an identity proves that address */
export async function isAddressProven(
	knex: Knex,
	addressId: string,
): Promise<boolean> {
	const proofRow: { id: string } | undefined = await knex
		.select('id')
		.from(IDENTITIES_COLLECTION)
		.where('email', addressId)
		.first();

	return proofRow !== undefined;
}
