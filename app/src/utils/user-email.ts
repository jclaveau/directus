import type { UserIdentity } from '@directus/types';
import { findFirstIdentity } from '@directus/utils';

type IdentityList = (string | Partial<UserIdentity>)[];

/**
 * The value of the user's first identity when it is an email one: an SSO
 * identity's value is the provider's identifier, never shown. The first
 * identity is the one flagged `primary`, else the oldest. A reader reads its
 * own identities only, so another user's identities are absent.
 */
export function userEmail(
	user?: { identities?: IdentityList | null } | null,
): string | null {
	const firstIdentity = findFirstIdentity(user?.identities ?? []);

	if (firstIdentity?.kind === 'email' && firstIdentity.value) {
		return firstIdentity.value;
	}

	return null;
}
