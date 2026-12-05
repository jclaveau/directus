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

test('returns the email of the first identity holding one', () => {
	expect(userName({
		identities: [{
			kind: 'email',
			value: 'test@example.com',
			email: 'test@example.com',
		}] as any,
	})).toBe('test@example.com');
});

test('returns the identity flagged primary over an older one', () => {
	expect(userName({
		identities: [
			{
				kind: 'email',
				value: 'old@example.com',
				email: 'old@example.com',
				primary: false,
				date_created: '2026-01-01T00:00:00.000Z',
			},
			{
				kind: 'email',
				value: 'flagged@example.com',
				email: 'flagged@example.com',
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
				kind: 'email',
				value: 'new@example.com',
				email: 'new@example.com',
				primary: false,
				date_created: '2026-06-01T00:00:00.000Z',
			},
			{
				kind: 'email',
				value: 'old@example.com',
				email: 'old@example.com',
				primary: false,
				date_created: '2026-01-01T00:00:00.000Z',
			},
		] as any,
	})).toBe('old@example.com');
});

test('returns an older email over an SSO identity flagged primary', () => {
	expect(userName({
		identities: [
			{
				kind: 'github',
				value: '583231',
				email: null,
				primary: true,
				date_created: '2026-06-01T00:00:00.000Z',
			},
			{
				kind: 'email',
				value: 'old@example.com',
				email: 'old@example.com',
				primary: false,
				date_created: '2026-01-01T00:00:00.000Z',
			},
		] as any,
	})).toBe('old@example.com');
});

test('returns the kind and value of an SSO identity holding no email', () => {
	expect(userName({
		identities: [
			{
				kind: 'github',
				value: 'octocat',
				email: null,
				primary: true,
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
