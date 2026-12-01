import type { MaybeWithMeta, User } from '@directus/types';
import { findFirstIdentity } from '@directus/utils';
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
