import { expect, test } from 'vitest';
import { findFirstIdentity, userEmail } from '@/utils/user-email';

test('Returns the value of the identity flagged primary', () => {
	expect(
		userEmail({
			identities: [
				{
					id: '4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
					user: '12345',
					kind: 'password',
					value: 'old@example.com',
					verified: true,
					primary: false,
					date_created: '2026-01-01T00:00:00.000Z',
					email: null,
					auth_data: null,
					user_info: null,
					scope: null,
				},
				{
					id: '9b2e7c1a-3d4f-4a5b-8c6d-7e8f9a0b1c2d',
					user: '12345',
					kind: 'password',
					value: 'ada@example.com',
					verified: false,
					primary: true,
					date_created: '2026-02-01T00:00:00.000Z',
					email: null,
					auth_data: null,
					user_info: null,
					scope: null,
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns the value of the oldest identity with none flagged', () => {
	expect(
		userEmail({
			identities: [
				{
					kind: 'password',
					value: 'new@example.com',
					primary: false,
					date_created: '2026-02-01T00:00:00.000Z',
				},
				{
					kind: 'password',
					value: 'ada@example.com',
					primary: false,
					date_created: '2026-01-01T00:00:00.000Z',
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns null when the first identity is an SSO one', () => {
	expect(
		userEmail({
			identities: [
				{
					kind: 'openid',
					value: 'f3c1d9e2',
					primary: true,
					date_created: '2026-02-01T00:00:00.000Z',
				},
				{
					kind: 'password',
					value: 'ada@example.com',
					primary: false,
					date_created: '2026-01-01T00:00:00.000Z',
				},
			],
		}),
	).toBe(null);
});

test('Returns null for identities read as their keys', () => {
	expect(userEmail({ identities: ['4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11'] }))
		.toBe(null);
});

test('Returns null for a user whose identities are not readable', () => {
	expect(userEmail({ identities: [] })).toBe(null);
	expect(userEmail({})).toBe(null);
	expect(userEmail(null)).toBe(null);
});

test('Finds the flagged identity, else the oldest', () => {
	expect(
		findFirstIdentity([
			{ id: 'newer', primary: false, date_created: '2026-02-01' },
			{ id: 'older', primary: false, date_created: '2026-01-01' },
		]),
	).toEqual({ id: 'older', primary: false, date_created: '2026-01-01' });

	expect(
		findFirstIdentity([
			{ id: 'older', primary: false, date_created: '2026-01-01' },
			{ id: 'flagged', primary: true, date_created: '2026-02-01' },
		]),
	).toEqual({ id: 'flagged', primary: true, date_created: '2026-02-01' });

	expect(findFirstIdentity([])).toBe(undefined);
});
