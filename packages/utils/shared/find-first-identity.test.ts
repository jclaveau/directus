import { expect, test } from 'vitest';
import { findFirstIdentity } from './find-first-identity.js';

test('finds the identity flagged primary, whatever its age', () => {
	expect(
		findFirstIdentity([
			{ id: 'b', primary: false, date_created: '2026-01-01T10:00:00Z' },
			{ id: 'a', primary: true, date_created: '2026-02-01T10:00:00Z' },
		]),
	).toEqual({ id: 'a', primary: true, date_created: '2026-02-01T10:00:00Z' });
});

test('finds the oldest identity when none is flagged', () => {
	expect(
		findFirstIdentity([
			{ id: 'a', primary: false, date_created: '2026-02-01T10:00:00Z' },
			{ id: 'b', primary: false, date_created: '2026-01-01T10:00:00Z' },
		]),
	).toEqual({ id: 'b', primary: false, date_created: '2026-01-01T10:00:00Z' });
});

test('breaks a tie on date_created on the smaller id', () => {
	expect(
		findFirstIdentity([
			{ id: 'id2', primary: false, date_created: '2026-12-01T10:00:00Z' },
			{ id: 'id1', primary: false, date_created: '2026-12-01T10:00:00Z' },
		]),
	).toEqual({ id: 'id1', primary: false, date_created: '2026-12-01T10:00:00Z' });
});

test('skips the identities read as their keys', () => {
	expect(
		findFirstIdentity([
			'4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
			null,
			{ id: 'a', kind: 'email', value: 'own@example.com' },
		]),
	).toEqual({ id: 'a', kind: 'email', value: 'own@example.com' });
});

test('finds none in an empty list', () => {
	expect(findFirstIdentity([])).toBe(undefined);
});
