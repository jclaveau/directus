import type { AppUser, ShareUser } from '@/types/user';

/**
 * 175 A: the account's only address moved to its owner's account and nothing
 * else logs in to it, so it waits for a new verified address.
 */
export function needsContactEmail(
	user: AppUser | ShareUser | null,
): user is AppUser {
	return user !== null
		&& 'id' in user
		&& user.emails?.length === 0
		&& user.identities?.length === 0;
}
