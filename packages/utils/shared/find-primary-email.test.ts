import { expect, test } from 'vitest';
import { findPrimaryEmail } from './find-primary-email.js';

test('finds the address flagged primary', () => {
	expect(
		findPrimaryEmail([
			{
				id: 'b',
				address: 'older@example.com',
				primary: false,
				date_created: '2026-01-01T10:00:00Z',
			},
			{
				id: 'a',
				address: 'primary@example.com',
				primary: true,
				date_created: '2026-02-01T10:00:00Z',
			},
		]),
	).toBe('primary@example.com');
});

test('finds the oldest address when none is flagged', () => {
	expect(
		findPrimaryEmail([
			{
				id: 'a',
				address: 'newer@example.com',
				primary: false,
				date_created: '2026-03-01T10:00:00Z',
			},
			{
				id: 'b',
				address: 'older@example.com',
				primary: false,
				date_created: '2026-02-01T10:00:00Z',
			},
		]),
	).toBe('older@example.com');
});

test('finds null among emails read as their keys', () => {
	expect(
		findPrimaryEmail(['4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11', null]),
	).toBe(null);
});

test('finds null in an empty list', () => {
	expect(findPrimaryEmail([])).toBe(null);
});
