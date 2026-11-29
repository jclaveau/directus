import type { UserIdentity } from '@directus/types';

type IdentityList = (string | Partial<UserIdentity>)[];

/**
 * The value of the user's first identity when it is a password one: an SSO
 * identity's value is the provider's identifier, never shown. The first
 * identity is the one flagged `primary`, else the oldest. A reader reads its
 * own identities only, so another user's identities are absent.
 */
export function userEmail(
	user?: { identities?: IdentityList | null } | null,
): string | null {
	const firstIdentity = findFirstIdentity(user?.identities ?? []);

	if (firstIdentity?.kind === 'password' && firstIdentity.value) {
		return firstIdentity.value;
	}

	return null;
}

export function findFirstIdentity(
	identities: IdentityList,
): Partial<UserIdentity> | undefined {
	const identityRows = identities.filter((identity) => {
		return typeof identity === 'object' && identity !== null;
	}) as Partial<UserIdentity>[];

	return [...identityRows].sort((left, right) => {
		if (Boolean(left.primary) !== Boolean(right.primary)) {
			return left.primary
				? -1
				: 1;
		}

		return String(left.date_created ?? '')
			.localeCompare(String(right.date_created ?? ''));
	})[0];
}
