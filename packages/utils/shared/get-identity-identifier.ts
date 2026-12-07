import type { UserIdentity } from '@directus/types';

/**
 * One identity's identifier, as `primary_identifier` gives a user's: its email,
 * else `<kind>:<value>` (an sso identity may hold no email), else null when its
 * kind or value is unread
 */
export function getIdentityIdentifier(
	identity: Partial<UserIdentity>,
): string | null {
	if (typeof identity.email === 'string' && identity.email !== '') {
		return identity.email;
	}

	if (!identity.kind || !identity.value) {
		return null;
	}

	return `${identity.kind}:${identity.value}`;
}
