import type { UserEmail } from '@directus/types';
import { findContactEmail } from '@directus/utils';

type EmailList = (string | Partial<UserEmail>)[];

/**
 * The user's `contact_email`, computed from the emails read with it. A reader
 * reads its own emails only, so another user's are absent.
 */
export function toContactEmail(
	user?: { emails?: EmailList | null } | null,
): string | null {
	return findContactEmail(user?.emails ?? []);
}
