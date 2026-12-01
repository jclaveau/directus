import {
	InvalidCredentialsError,
	ServiceUnavailableError,
} from '@directus/errors';
import ldap, { type Error as LdapError, type SearchEntry } from 'ldapjs';

export const toDirectusError = (ldapError: LdapError) => { // bb-out-of-scope: #619
	if (
		ldapError instanceof ldap.InappropriateAuthenticationError ||
		ldapError instanceof ldap.InvalidCredentialsError ||
		ldapError instanceof ldap.InsufficientAccessRightsError
	) {
		return new InvalidCredentialsError();
	}

	return new ServiceUnavailableError({
		service: 'ldap',
		reason: `Service returned unexpected error: ${ldapError.message}`,
	});
};

export const readEntryValue = (
	entryValue: string | string[] | undefined,
): string | undefined => { // bb-out-of-scope: #619 LDAP login
	return typeof entryValue === 'object'
		? entryValue[0]
		: entryValue;
};

// ldapjs v3's SearchEntry dropped the flat `.object` attribute map; rebuild it
// from `.pojo.attributes`, collapsing single-value attributes to a string as v2
// did.
export const ldapEntryToObject = (
	searchEntry: SearchEntry,
): Record<string, string | string[] | undefined> => { // bb-out-of-scope: #619
	const entryObject: Record<string, string | string[]> = {};

	for (const { type, values } of searchEntry.pojo.attributes) {
		entryObject[type] = values.length === 1
			? values[0]!
			: values;
	}

	return entryObject;
};
