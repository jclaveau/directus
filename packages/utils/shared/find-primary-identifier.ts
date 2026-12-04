import type { UserIdentity } from '@directus/types';
import { sortIdentities } from './find-first-identity.js';
import { findPrimaryEmail } from './find-primary-email.js';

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

	const firstIdentity = sortIdentities(identities)[0];

	if (!firstIdentity?.kind || !firstIdentity.value) {
		return null;
	}

	return `${firstIdentity.kind}:${firstIdentity.value}`;
}
