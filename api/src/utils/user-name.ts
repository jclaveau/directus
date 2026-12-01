import type { MaybeWithMeta, User, UserIdentity } from '@directus/types';
import { EMAIL_IDENTITY_KIND } from '../auth/utils/user-identities.js';

export function userName(user: MaybeWithMeta<Partial<User>>): string {
	if (!user) {
		return 'Unknown User';
	}

	if (user.first_name && user.last_name) {
		return `${user.first_name} ${user.last_name}`;
	}

	if (user.first_name) {
		return user.first_name;
	}

	const firstIdentity = findFirstIdentity(user.identities ?? []);

	// An SSO identity's value is the provider's identifier, never shown
	if (firstIdentity?.kind === EMAIL_IDENTITY_KIND && firstIdentity.value) {
		return firstIdentity.value;
	}

	return 'Unknown User';
}

/**
 * The identity an account is shown by: the one flagged `primary`, else the
 * oldest. A reader reads its own identities only.
 */
function findFirstIdentity(
	identities: (string | Partial<UserIdentity>)[],
): Partial<UserIdentity> | undefined {
	const identityRows = identities.filter((identity) => {
		return typeof identity === 'object';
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
