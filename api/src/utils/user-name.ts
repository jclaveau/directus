import type {
	MaybeWithMeta,
	User,
	UserEmail,
	UserIdentity,
} from '@directus/types';
import { findPrimaryIdentifier } from '@directus/utils';

/** What `userName` reads: rows selected in part name the user too */
type NamedUser = Partial<Omit<User, 'emails' | 'identities'>> & {
	emails?: (string | Partial<UserEmail>)[];
	identities?: (string | Partial<UserIdentity>)[];
};

export function userName(user: MaybeWithMeta<NamedUser>): string {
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
