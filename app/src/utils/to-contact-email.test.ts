import { expect, test } from 'vitest';
import { toContactEmail } from '@/utils/to-contact-email';

test('Returns the address flagged contact', () => {
	expect(
		toContactEmail({
			emails: [
				{
					address: 'old@example.com',
					contact: false,
					date_created: '2026-01-01T00:00:00.000Z',
				},
				{
					address: 'ada@example.com',
					contact: true,
					date_created: '2026-02-01T00:00:00.000Z',
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns the oldest address with none flagged', () => {
	expect(
		toContactEmail({
			emails: [
				{
					address: 'new@example.com',
					contact: false,
					date_created: '2026-02-01T00:00:00.000Z',
				},
				{
					address: 'ada@example.com',
					contact: false,
					date_created: '2026-01-01T00:00:00.000Z',
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns null for emails read as their keys', () => {
	expect(toContactEmail({ emails: ['4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11'] }))
		.toBe(null);
});

test('Returns null for a user whose emails are not readable', () => {
	expect(toContactEmail({ emails: [] })).toBe(null);
	expect(toContactEmail({})).toBe(null);
	expect(toContactEmail(null)).toBe(null);
});
