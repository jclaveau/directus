import type { UserEmail } from '@directus/types';
import type { Knex } from 'knex';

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
