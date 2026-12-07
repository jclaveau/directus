import type { UserIdentity } from '@directus/types';
import { findFirstIdentity } from './find-first-identity.js';
import { findPrimaryEmail } from './find-primary-email.js';
import { getIdentityIdentifier } from './get-identity-identifier.js';

/**
 * A user's `primary_identifier`: its `primary_email`, else `<kind>:<value>` of
 * its first identity, else null when that identity or its value is unread
 */
export function findPrimaryIdentifier(
	identities: (string | Partial<UserIdentity> | null)[],
): string | null {
	const primaryEmail = findPrimaryEmail(identities);

	if (primaryEmail !== null) {
		return primaryEmail;
	}

	const firstIdentity = findFirstIdentity(identities);

	return firstIdentity
		? getIdentityIdentifier(firstIdentity)
		: null;
}
