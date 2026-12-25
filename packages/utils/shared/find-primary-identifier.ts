import type { UserEmail, UserIdentity } from '@directus/types';
import { findFirstIdentity } from './find-first-identity.js';
import { findContactEmail } from './find-contact-email.js';

/** The fields of a user `findPrimaryIdentifier` reads */
export const PRIMARY_IDENTIFIER_FIELDS = [
	'emails.address',
	'emails.contact',
	'emails.date_created',
	'emails.id',
	'identities.kind',
	'identities.value',
	'identities.date_created',
	'identities.id',
];

/**
 * A user's `primary_identifier`: its `contact_email`, else `<kind>:<value>` of
 * its oldest login identity, else null when that one or its value is unread
 */
export function findPrimaryIdentifier(
	emails: (string | Partial<UserEmail> | null)[],
	identities: (string | Partial<UserIdentity> | null)[],
): string | null {
	const contactEmail = findContactEmail(emails);

	if (contactEmail !== null) {
		return contactEmail;
	}

	const firstIdentity = findFirstIdentity(identities);

	if (!firstIdentity?.kind || !firstIdentity.value) {
		return null;
	}

	return `${firstIdentity.kind}:${firstIdentity.value}`;
}
