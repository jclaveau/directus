import type { UserIdentity } from '@directus/types';
import { sortAccountRows } from './sort-account-rows.js';

/**
 * The identity a mailed link writes: it proves its address, and logs in to
 * nothing, so no login list shows it nor offers to remove it.
 */
export const MAIL_LINK_IDENTITY_KIND = 'mail-link';

/** A user's oldest identity it logs in by: a mail-link one proves an address */
export function findFirstLoginIdentity(
	identities: (string | Partial<UserIdentity> | null)[],
): Partial<UserIdentity> | undefined {
	return sortAccountRows<UserIdentity>(identities)
		.find(({ kind }) => kind !== MAIL_LINK_IDENTITY_KIND);
}
