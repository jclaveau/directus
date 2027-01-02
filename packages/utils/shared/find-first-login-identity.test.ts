import { expect, test } from 'vitest';
import { findFirstLoginIdentity } from './find-first-login-identity.js';

test('finds the oldest identity', () => {
	expect(
		findFirstLoginIdentity([
			{ id: 'a', date_created: '2026-02-01T10:00:00Z' },
			{ id: 'b', date_created: '2026-01-01T10:00:00Z' },
		]),
	).toEqual({ id: 'b', date_created: '2026-01-01T10:00:00Z' });
});

test('breaks a tie on date_created on the smaller id', () => {
	expect(
		findFirstLoginIdentity([
			{ id: 'id2', date_created: '2026-12-01T10:00:00Z' },
			{ id: 'id1', date_created: '2026-12-01T10:00:00Z' },
		]),
	).toEqual({ id: 'id1', date_created: '2026-12-01T10:00:00Z' });
});

test('skips the identities read as their keys', () => {
	expect(
		findFirstLoginIdentity([
			'4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
			null,
			{ id: 'a', kind: 'github', value: 'octocat' },
		]),
	).toEqual({ id: 'a', kind: 'github', value: 'octocat' });
});

test('finds none in an empty list', () => {
	expect(findFirstLoginIdentity([])).toBe(undefined);
});

test('finds the oldest identity read as Dates, as node-pg reads them', () => {
	expect(
		findFirstLoginIdentity([
			{ id: 'google', date_created: new Date('2026-12-07T10:00:00Z') as never },
			{ id: 'github', date_created: new Date('2026-12-01T10:00:00Z') as never },
		]),
	).toEqual({ id: 'github', date_created: new Date('2026-12-01T10:00:00Z') });
});
