import { expect, test } from 'vitest';
import { needsEmail } from './needs-email';

test('an account with neither address nor identity needs an email', () => {
	expect(needsEmail({ id: 'eve', emails: [], identities: [] } as any))
		.toBe(true);
});

test('an account something else logs in to does not (175 A)', () => {
	expect(needsEmail({
		id: 'eve',
		emails: [],
		identities: [{ id: 'discord-identity' }],
	} as any)).toBe(false);

	expect(needsEmail({
		id: 'eve',
		emails: [{ id: 'eve-email' }],
		identities: [],
	} as any)).toBe(false);
});

test('a share, a logged out user and unreadable rows do not', () => {
	expect(needsEmail({
		share: 'share-id',
		admin_access: false,
		app_access: false,
	} as any)).toBe(false);

	expect(needsEmail(null)).toBe(false);
	expect(needsEmail({ id: 'eve' } as any)).toBe(false);
});
