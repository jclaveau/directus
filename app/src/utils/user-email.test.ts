import { expect, test } from 'vitest';
import { userEmail } from '@/utils/user-email';

test('Returns the email of the identity flagged primary', () => {
	expect(
		userEmail({
			identities: [
				{
					id: '4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
					user: '12345',
					kind: 'email',
					value: 'old@example.com',
					verified: true,
					primary: false,
					date_created: '2026-01-01T00:00:00.000Z',
					email: 'old@example.com',
					auth_data: null,
					user_info: null,
					scope: null,
				},
				{
					id: '9b2e7c1a-3d4f-4a5b-8c6d-7e8f9a0b1c2d',
					user: '12345',
					kind: 'email',
					value: 'ada@example.com',
					verified: false,
					primary: true,
					date_created: '2026-02-01T00:00:00.000Z',
					email: 'ada@example.com',
					auth_data: null,
					user_info: null,
					scope: null,
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns the email of the oldest identity with none flagged', () => {
	expect(
		userEmail({
			identities: [
				{
					kind: 'email',
					value: 'new@example.com',
					email: 'new@example.com',
					primary: false,
					date_created: '2026-02-01T00:00:00.000Z',
				},
				{
					kind: 'email',
					value: 'ada@example.com',
					email: 'ada@example.com',
					primary: false,
					date_created: '2026-01-01T00:00:00.000Z',
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns an older identity\'s email over an SSO one flagged primary', () => {
	expect(
		userEmail({
			identities: [
				{
					kind: 'openid',
					value: 'f3c1d9e2',
					email: null,
					primary: true,
					date_created: '2026-02-01T00:00:00.000Z',
				},
				{
					kind: 'email',
					value: 'ada@example.com',
					email: 'ada@example.com',
					primary: false,
					date_created: '2026-01-01T00:00:00.000Z',
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns the email an SSO identity holds', () => {
	expect(
		userEmail({
			identities: [
				{
					kind: 'openid',
					value: 'f3c1d9e2',
					email: 'ada@example.com',
					primary: true,
					date_created: '2026-02-01T00:00:00.000Z',
				},
			],
		}),
	).toBe('ada@example.com');
});

test('Returns null when no identity holds an email', () => {
	expect(
		userEmail({
			identities: [
				{
					kind: 'openid',
					value: 'f3c1d9e2',
					email: null,
					primary: true,
					date_created: '2026-02-01T00:00:00.000Z',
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
