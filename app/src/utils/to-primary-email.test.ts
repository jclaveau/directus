import { expect, test } from 'vitest';
import { toPrimaryEmail } from '@/utils/to-primary-email';

test('Returns the address flagged primary', () => {
	expect(
		toPrimaryEmail({
			emails: [
				{
					address: 'old@example.com',
					primary: false,
					date_created: '2026-01-01T00:00:00.000Z',
				},
				{
					address: 'ada@example.com',
					primary: true,
					date_created: '2026-02-01T00:00:00.000Z',
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns the oldest address with none flagged', () => {
	expect(
		toPrimaryEmail({
			emails: [
				{
					address: 'new@example.com',
					primary: false,
					date_created: '2026-02-01T00:00:00.000Z',
				},
				{
					address: 'ada@example.com',
					primary: false,
					date_created: '2026-01-01T00:00:00.000Z',
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns null for emails read as their keys', () => {
	expect(toPrimaryEmail({ emails: ['4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11'] }))
		.toBe(null);
});

test('Returns null for a user whose emails are not readable', () => {
	expect(toPrimaryEmail({ emails: [] })).toBe(null);
	expect(toPrimaryEmail({})).toBe(null);
	expect(toPrimaryEmail(null)).toBe(null);
});
