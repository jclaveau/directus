import type { UserEmail, UserIdentity } from '@directus/types';
import { findFirstIdentity } from './find-first-identity.js';
import { findPrimaryEmail } from './find-primary-email.js';

/**
 * A user's `primary_identifier`: its `primary_email`, else `<kind>:<value>` of
 * its oldest login identity, else null when that one or its value is unread
 */
export function findPrimaryIdentifier(
	emails: (string | Partial<UserEmail> | null)[],
	identities: (string | Partial<UserIdentity> | null)[],
): string | null {
	const primaryEmail = findPrimaryEmail(emails);

	if (primaryEmail !== null) {
		return primaryEmail;
	}

	const firstIdentity = findFirstIdentity(identities);

	if (!firstIdentity?.kind || !firstIdentity.value) {
		return null;
	}

	return `${firstIdentity.kind}:${firstIdentity.value}`;
}
