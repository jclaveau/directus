import { expect, test } from 'vitest';
import { findPrimaryIdentifier } from './find-primary-identifier.js';

test('finds the primary address first', () => {
	expect(
		findPrimaryIdentifier(
			[{ id: 'a', address: 'octocat@example.com', primary: true }],
			[{ id: 'b', kind: 'github', value: 'octocat' }],
		),
	).toBe('octocat@example.com');
});

test('finds the kind and value of the oldest identity without any address', () => {
	expect(
		findPrimaryIdentifier([], [
			{
				id: 'a',
				kind: 'gitlab',
				value: 'octo-gitlab',
				date_created: '2026-03-01T10:00:00Z',
			},
			{
				id: 'b',
				kind: 'github',
				value: 'octocat',
				date_created: '2026-02-01T10:00:00Z',
			},
		]),
	).toBe('github:octocat');
});

test('finds the login of an account whose mail-link identity is older', () => {
	expect(
		findPrimaryIdentifier([], [
			{
				id: 'a',
				kind: 'mail-link',
				value: 'octocat@example.com',
				date_created: '2026-02-01T10:00:00Z',
			},
			{
				id: 'b',
				kind: 'github',
				value: 'octocat',
				date_created: '2026-03-01T10:00:00Z',
			},
		]),
	).toBe('github:octocat');
});

test('finds null when the oldest identity\'s value is unread', () => {
	expect(
		findPrimaryIdentifier([], [{ id: 'a', kind: 'github' }]),
	).toBe(null);
});

test('finds null among rows read as their keys', () => {
	expect(
		findPrimaryIdentifier(
			['0d3c1f5e-2b7a-4b0e-9a11-7c3a5d1e2f10'],
			['4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11'],
		),
	).toBe(null);
});

test('finds null in empty lists', () => {
	expect(findPrimaryIdentifier([], [])).toBe(null);
});
