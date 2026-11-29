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

test('returns the first identity value when it is a password identity', () => {
	expect(userName({
		identities: [{
			kind: 'password',
			value: 'test@example.com',
		}] as any,
	})).toBe('test@example.com');
});

test('returns the identity flagged primary over an older one', () => {
	expect(userName({
		identities: [
			{
				kind: 'password',
				value: 'old@example.com',
				primary: false,
				date_created: '2026-01-01T00:00:00.000Z',
			},
			{
				kind: 'password',
				value: 'flagged@example.com',
				primary: true,
				date_created: '2026-06-01T00:00:00.000Z',
			},
		] as any,
	})).toBe('flagged@example.com');
});

test('returns the oldest identity when none is flagged primary', () => {
	expect(userName({
		identities: [
			{
				kind: 'password',
				value: 'new@example.com',
				primary: false,
				date_created: '2026-06-01T00:00:00.000Z',
			},
			{
				kind: 'password',
				value: 'old@example.com',
				primary: false,
				date_created: '2026-01-01T00:00:00.000Z',
			},
		] as any,
	})).toBe('old@example.com');
});

test('returns "Unknown User" when the first identity is an SSO identity', () => {
	expect(userName({
		identities: [
			{
				kind: 'github',
				value: '583231',
				primary: true,
				date_created: '2026-06-01T00:00:00.000Z',
			},
			{
				kind: 'password',
				value: 'old@example.com',
				primary: false,
				date_created: '2026-01-01T00:00:00.000Z',
			},
		] as any,
	})).toBe(unknownUser);
});

test('returns "Unknown User" when the identities are bare keys', () => {
	expect(userName({
		identities: ['6f0c4c7e-0d6a-4f8e-9a51-2a0f4b8e9c11'],
	})).toBe(unknownUser);
});

test('should return "Unknown User" when user is empty', () => {
	expect(userName({})).toBe(unknownUser);
});
