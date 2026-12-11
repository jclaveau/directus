import { i18n } from '@/lang';
import { User } from '@directus/types';
import { findPrimaryIdentifier } from '@directus/utils';

export function userName(user?: Partial<User>): string {
	if (!user) {
		return i18n.global.t('unknown_user') as string;
	}

	if (user.first_name && user.last_name) {
		return `${user.first_name} ${user.last_name}`;
	}

	if (user.first_name) {
		return user.first_name;
	}

	const primaryIdentifier = findPrimaryIdentifier(
		user.emails ?? [],
		user.identities ?? [],
	);

	if (primaryIdentifier) {
		return primaryIdentifier;
	}

	return i18n.global.t('unknown_user') as string;
}
