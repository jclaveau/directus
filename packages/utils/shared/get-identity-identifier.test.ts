import { expect, test } from 'vitest';
import { getIdentityIdentifier } from './get-identity-identifier.js';

test('gets the email of an identity holding one', () => {
	expect(
		getIdentityIdentifier({
			kind: 'google',
			value: '1234567890',
			email: 'octocat@example.com',
		}),
	).toBe('octocat@example.com');
});

test('gets the kind and value of an identity without any email', () => {
	expect(
		getIdentityIdentifier({
			kind: 'discord',
			value: '9876543210',
			email: null,
		}),
	).toBe('discord:9876543210');
});

test('gets the kind and value of an identity whose email is empty', () => {
	expect(
		getIdentityIdentifier({
			kind: 'discord',
			value: '9876543210',
			email: '',
		}),
	).toBe('discord:9876543210');
});

test('gets null when the value is unread', () => {
	expect(
		getIdentityIdentifier({
			kind: 'discord',
			email: null,
		}),
	).toBe(null);
});
