import type { UserIdentity } from '@directus/types';
import { findPrimaryEmail } from '@directus/utils';

type IdentityList = (string | Partial<UserIdentity>)[];

/**
 * The user's `primary_email`, computed from the identities read with it. A
 * reader reads its own identities only, so another user's are absent.
 */
export function userEmail(
	user?: { identities?: IdentityList | null } | null,
): string | null {
	return findPrimaryEmail(user?.identities ?? []);
}
