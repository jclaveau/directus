import type { UserEmail } from '@directus/types';
import { findPrimaryEmail } from '@directus/utils';

type EmailList = (string | Partial<UserEmail>)[];

/**
 * The user's `primary_email`, computed from the emails read with it. A reader
 * reads its own emails only, so another user's are absent.
 */
export function toPrimaryEmail(
	user?: { emails?: EmailList | null } | null,
): string | null {
	return findPrimaryEmail(user?.emails ?? []);
}
