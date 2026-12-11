import type { MaybeWithMeta, User } from '@directus/types';
import { findPrimaryIdentifier } from '@directus/utils';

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

	return findPrimaryIdentifier(user.emails ?? [], user.identities ?? [])
		?? 'Unknown User';
}
