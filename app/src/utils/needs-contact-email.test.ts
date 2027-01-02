import { expect, test } from 'vitest';
import { needsContactEmail } from './needs-contact-email';

test('an account with neither address nor identity needs an email', () => {
	expect(needsContactEmail({ id: 'eve', emails: [], identities: [] } as any))
		.toBe(true);
});

test('an account something else logs in to does not (175 A)', () => {
	expect(needsContactEmail({
		id: 'eve',
		emails: [],
		identities: [{ id: 'discord-identity' }],
	} as any)).toBe(false);

	expect(needsContactEmail({
		id: 'eve',
		emails: [{ id: 'eve-email' }],
		identities: [],
	} as any)).toBe(false);
});

test('a share, a logged out user and unreadable rows do not', () => {
	expect(needsContactEmail({
		share: 'share-id',
		admin_access: false,
		app_access: false,
	} as any)).toBe(false);

	expect(needsContactEmail(null)).toBe(false);
	expect(needsContactEmail({ id: 'eve' } as any)).toBe(false);
});
