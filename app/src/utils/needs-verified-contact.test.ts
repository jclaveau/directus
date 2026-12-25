import { expect, test } from 'vitest';
import { needsVerifiedContact } from './needs-verified-contact';

test('a contact address an identity proves is verified', () => {
	expect(needsVerifiedContact({
		emails: [
			{ id: 'home', contact: false },
			{ id: 'work', contact: true },
		],
		identities: [{ email: 'home' }, { email: 'work' }],
	} as any)).toBe(false);
});

test('one only another address has an identity for is not', () => {
	expect(needsVerifiedContact({
		emails: [
			{ id: 'home', contact: false },
			{ id: 'work', contact: true },
		],
		identities: [{ email: 'home' }],
	} as any)).toBe(true);
});

test('an account without address needs one, logged in to or not', () => {
	expect(needsVerifiedContact({ emails: [], identities: [] })).toBe(true);

	expect(needsVerifiedContact({
		emails: [],
		identities: [{ email: null }],
	} as any)).toBe(true);
});
