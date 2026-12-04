import { expect, test } from 'vitest';
import { findPrimaryEmail } from './find-primary-email.js';

test('finds the email of the identity flagged primary', () => {
	expect(
		findPrimaryEmail([
			{
				id: 'b',
				kind: 'email',
				email: 'older@example.com',
				primary: false,
				date_created: '2026-01-01T10:00:00Z',
			},
			{
				id: 'a',
				kind: 'email',
				email: 'primary@example.com',
				primary: true,
				date_created: '2026-02-01T10:00:00Z',
			},
		]),
	).toBe('primary@example.com');
});

test('finds the email of the next identity when the first holds none', () => {
	expect(
		findPrimaryEmail([
			{
				id: 'a',
				kind: 'github',
				value: 'octocat',
				email: null,
				primary: true,
				date_created: '2026-01-01T10:00:00Z',
			},
			{
				id: 'c',
				kind: 'email',
				value: 'newer@example.com',
				email: 'newer@example.com',
				primary: false,
				date_created: '2026-03-01T10:00:00Z',
			},
			{
				id: 'b',
				kind: 'email',
				value: 'older@example.com',
				email: 'older@example.com',
				primary: false,
				date_created: '2026-02-01T10:00:00Z',
			},
		]),
	).toBe('older@example.com');
});

test('finds the email an SSO identity holds', () => {
	expect(
		findPrimaryEmail([
			{
				id: 'a',
				kind: 'github',
				value: 'octocat',
				email: 'octocat@example.com',
				primary: true,
				date_created: '2026-01-01T10:00:00Z',
			},
		]),
	).toBe('octocat@example.com');
});

test('finds null when no identity holds an email', () => {
	expect(
		findPrimaryEmail([
			{
				id: 'a',
				kind: 'github',
				value: 'octocat',
				email: null,
				primary: true,
				date_created: '2026-01-01T10:00:00Z',
			},
		]),
	).toBe(null);
});

test('finds null among identities read as their keys', () => {
	expect(
		findPrimaryEmail(['4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11', null]),
	).toBe(null);
});

test('finds null in an empty list', () => {
	expect(findPrimaryEmail([])).toBe(null);
});
