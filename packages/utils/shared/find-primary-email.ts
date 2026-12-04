import type { UserIdentity } from '@directus/types';
import { sortIdentities } from './find-first-identity.js';

/**
 * A user's `primary_email`: the email of the first identity holding one, in
 * `sortIdentities` order, else null
 */
export function findPrimaryEmail(
	identities: (string | Partial<UserIdentity> | null)[],
): string | null {
	const emailIdentity = sortIdentities(identities).find((identity) => {
		return typeof identity.email === 'string' && identity.email !== '';
	});

	return emailIdentity?.email ?? null;
}
