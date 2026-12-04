import { expect, test } from 'vitest';
import { findPrimaryIdentifier } from './find-primary-identifier.js';

test('finds the primary email first', () => {
	expect(
		findPrimaryIdentifier([
			{
				id: 'a',
				kind: 'github',
				value: 'octocat',
				email: null,
				primary: true,
				date_created: '2026-01-01T10:00:00Z',
			},
			{
				id: 'b',
				kind: 'email',
				value: 'octocat@example.com',
				email: 'octocat@example.com',
				primary: false,
				date_created: '2026-02-01T10:00:00Z',
			},
		]),
	).toBe('octocat@example.com');
});

test('finds the kind and value of the first identity without any email', () => {
	expect(
		findPrimaryIdentifier([
			{
				id: 'b',
				kind: 'gitlab',
				value: 'octo-gitlab',
				email: null,
				primary: false,
				date_created: '2026-02-01T10:00:00Z',
			},
			{
				id: 'a',
				kind: 'github',
				value: 'octocat',
				email: null,
				primary: true,
				date_created: '2026-03-01T10:00:00Z',
			},
		]),
	).toBe('github:octocat');
});

test('finds null when the first identity\'s value is unread', () => {
	expect(
		findPrimaryIdentifier([
			{
				id: 'a',
				kind: 'github',
				email: null,
				primary: true,
				date_created: '2026-01-01T10:00:00Z',
			},
		]),
	).toBe(null);
});

test('finds null among identities read as their keys', () => {
	expect(
		findPrimaryIdentifier(['4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11']),
	).toBe(null);
});

test('finds null in an empty list', () => {
	expect(findPrimaryIdentifier([])).toBe(null);
});
