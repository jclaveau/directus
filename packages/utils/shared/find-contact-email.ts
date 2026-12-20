import type { UserEmail } from '@directus/types';
import { sortAccountRows } from './find-first-identity.js';

/** A user's `contact_email`: its contact address, else its oldest, else null */
export function findContactEmail(
	emails: (string | Partial<UserEmail> | null)[],
): string | null {
	const addressRow = sortAccountRows<UserEmail>(emails).find((emailRow) => {
		return typeof emailRow.address === 'string' && emailRow.address !== '';
	});

	return addressRow?.address ?? null;
}
