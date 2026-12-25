import type { User } from '@directus/types';

/**
 * 333 A: the API sets up no TFA without a verified contact address (329 A): the
 * flagged row holds an identity proving it, as `isAddressProven` reads it.
 */
export function needsVerifiedContact(
	{ emails, identities }: Pick<User, 'emails' | 'identities'>,
): boolean {
	const contactRow = emails?.find((emailRow) => {
		return typeof emailRow === 'object' && emailRow.contact;
	});

	return typeof contactRow !== 'object'
		|| !identities?.some((identityRow) => {
			return typeof identityRow === 'object'
				&& identityRow.email === contactRow.id;
		});
}
