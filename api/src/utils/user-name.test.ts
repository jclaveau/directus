import { expect, test } from 'vitest';
import { userName } from './user-name.js';

const unknownUser = 'Unknown User';

test('should return "Unknown User" when user is undefined', () => {
	expect(userName(undefined as any)).toBe(unknownUser);
});

test('should return "Test User" when user first name is "Test" and last name is "User"', () => {
	expect(userName({ first_name: 'Test', last_name: 'User' })).toBe('Test User');
});

test('should return "Test" when user first name is "Test" but does not have last name', () => {
	expect(userName({ first_name: 'Test' })).toBe('Test');
});

test('returns the address of an account without a name', () => {
	expect(userName({
		emails: [{ address: 'test@example.com' }] as any,
	})).toBe('test@example.com');
});

test('returns the primary address over an older one', () => {
	expect(userName({
		emails: [
			{
				address: 'old@example.com',
				primary: false,
				date_created: '2026-01-01T00:00:00.000Z',
			},
			{
				address: 'flagged@example.com',
				primary: true,
				date_created: '2026-06-01T00:00:00.000Z',
			},
		] as any,
	})).toBe('flagged@example.com');
});

test('returns the oldest address when none is primary', () => {
	expect(userName({
		emails: [
			{
				address: 'new@example.com',
				primary: false,
				date_created: '2026-06-01T00:00:00.000Z',
			},
			{
				address: 'old@example.com',
				primary: false,
				date_created: '2026-01-01T00:00:00.000Z',
			},
		] as any,
	})).toBe('old@example.com');
});

test('returns an address over an SSO identity', () => {
	expect(userName({
		emails: [{ address: 'old@example.com' }] as any,
		identities: [{ kind: 'github', value: '583231' }] as any,
	})).toBe('old@example.com');
});

test('returns the kind and value of the SSO identity without any address', () => {
	expect(userName({
		identities: [
			{
				kind: 'github',
				value: 'octocat',
				email: null,
				date_created: '2026-06-01T00:00:00.000Z',
			},
		] as any,
	})).toBe('github:octocat');
});

test('returns "Unknown User" when the identities are bare keys', () => {
	expect(userName({
		identities: ['6f0c4c7e-0d6a-4f8e-9a51-2a0f4b8e9c11'],
	})).toBe(unknownUser);
});

test('should return "Unknown User" when user is empty', () => {
	expect(userName({})).toBe(unknownUser);
});
