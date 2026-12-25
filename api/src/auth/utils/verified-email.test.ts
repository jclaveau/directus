import { expect, test } from 'vitest';
import {
	describeUnverifiableEmail,
	isEmailVouched,
} from './verified-email.js';

test.each([
	[true, true],
	['true', true],
	[false, false],
	['false', false],
	['TRUE', false],
	[1, false],
	[null, false],
	[undefined, false],
])('the flag %j vouches for the email: %s', (verifiedFlag, isVouched) => {
	expect(isEmailVouched(verifiedFlag)).toBe(isVouched);
});

test.each([
	[{ protocol: 'openid' }],
	[{ protocol: 'oauth2', emailVerifiedKey: 'verified' }],
	[{ protocol: 'oauth2', emailsUrl: 'https://api.github.com/user/emails' }],
	[{ protocol: 'oauth2', requireVerifiedEmail: false }],
	[{ protocol: 'saml', requireVerifiedEmail: false }],
	[{ protocol: 'ldap', requireVerifiedEmail: false }],
	[{ protocol: 'password' }],
])('a provider configured %j boots', (providerConfig) => {
	expect(describeUnverifiableEmail('sso', providerConfig)).toBe(null);
});

test('an oauth2 provider without the key is refused by default', () => {
	expect(describeUnverifiableEmail('mockoauth', { protocol: 'oauth2' })).toBe(
		'"AUTH_MOCKOAUTH_REQUIRE_VERIFIED_EMAIL" is true by default, but provider'
		+ ' "mockoauth" (oauth2) can\'t tell a verified email:'
		+ ' set "AUTH_MOCKOAUTH_EMAIL_VERIFIED_KEY",'
		+ ' or set "AUTH_MOCKOAUTH_REQUIRE_VERIFIED_EMAIL" to false',
	);
});

test('a saml provider set to require it is refused', () => {
	expect(describeUnverifiableEmail('corp', {
		protocol: 'saml',
		requireVerifiedEmail: true,
	})).toBe(
		'"AUTH_CORP_REQUIRE_VERIFIED_EMAIL" is true, but provider'
		+ ' "corp" (saml) can\'t tell a verified email:'
		+ ' set "AUTH_CORP_REQUIRE_VERIFIED_EMAIL" to false',
	);
});

test('an ldap provider is refused by default', () => {
	expect(describeUnverifiableEmail('directory', { protocol: 'ldap' })).toBe(
		'"AUTH_DIRECTORY_REQUIRE_VERIFIED_EMAIL" is true by default, but provider'
		+ ' "directory" (ldap) can\'t tell a verified email:'
		+ ' set "AUTH_DIRECTORY_REQUIRE_VERIFIED_EMAIL" to false',
	);
});
