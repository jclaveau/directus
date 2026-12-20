import type { UserEmail } from '@directus/types';
import type { Knex } from 'knex';
import { IDENTITIES_COLLECTION } from './stored-user-identities.js';

export const EMAILS_COLLECTION = 'directus_user_emails';

/** An address row as the database returns it */
export type StoredUserEmail = Omit<UserEmail, 'user' | 'identities'> & {
	user: string;
};

function selectEmailByAddress(knex: Knex, address: string) {
	return knex
		.select<StoredUserEmail>('*')
		.from(EMAILS_COLLECTION)
		// 83 A: the database folds both sides, as its unique-address check does
		.whereRaw('LOWER(??) = LOWER(?)', ['address', address])
		.first();
}

/**
 * The row of that address, case aside: the unique index on `lower(address)`
 * holds at most one.
 */
export async function fetchEmailByAddress(
	knex: Knex,
	address: string,
): Promise<StoredUserEmail | undefined> {
	return await selectEmailByAddress(knex, address);
}

/** The account's contact address: its one row flagged `contact` (101 A) */
export async function fetchContactEmail(
	knex: Knex,
	userId: string,
): Promise<StoredUserEmail | undefined> {
	return await knex
		.select<StoredUserEmail>('*')
		.from(EMAILS_COLLECTION)
		.where({ user: userId, contact: true })
		.first();
}

/**
 * The row of that address, locked until the transaction ends: an identity
 * proving the address meanwhile waits, so what `isAddressProven` answers next
 * stays true.
 * TODO(#610): SQLite ignores FOR UPDATE
 */
export async function lockEmailByAddress(
	trx: Knex,
	address: string,
): Promise<StoredUserEmail | undefined> {
	return await selectEmailByAddress(trx, address).forUpdate();
}

/**
 * An address is verified while an identity points at it: the SSO login or
 * the mailed link that proved it. A subquery of the identities proving the
 * address row the outer query reads.
 */
export function selectAddressProofs(knex: Knex): Knex.QueryBuilder {
	return knex
		.select(1)
		.from(IDENTITIES_COLLECTION)
		.where(
			`${IDENTITIES_COLLECTION}.email`,
			knex.ref(`${EMAILS_COLLECTION}.id`),
		);
}

/** Whether an identity proves that address */
export async function isAddressProven(
	knex: Knex,
	addressId: string,
): Promise<boolean> {
	const proofIdentityRow: { id: string } | undefined = await knex
		.select('id')
		.from(IDENTITIES_COLLECTION)
		.where('email', addressId)
		.first();

	return proofIdentityRow !== undefined;
}
