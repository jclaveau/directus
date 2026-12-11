import { beforeEach, expect, test } from 'vitest';

import {
	askPendingClaim,
	decodePendingToken,
	forgetPendingToken,
	keepPendingToken,
	readPendingHash,
	readPendingToken,
	takePendingClaim,
	toPendingPage,
} from './pending-address';

beforeEach(() => {
	sessionStorage.clear();
});

test('the fragment carries the proof to its page and back', () => {
	expect(toPendingPage('a.b.c'))
		.toEqual({ path: '/pending-address', hash: '#pending=a.b.c' });

	expect(readPendingHash('#pending=a.b.c')).toBe('a.b.c');
	expect(readPendingHash('#section')).toBe(null);
	expect(readPendingHash('')).toBe(null);
});

test('a choice to log in claims once', () => {
	keepPendingToken('a.b.c');
	expect(takePendingClaim()).toBe(false);

	askPendingClaim();
	expect(takePendingClaim()).toBe(true);
	expect(takePendingClaim()).toBe(false);
	expect(readPendingToken()).toBe('a.b.c');
});

test('a choice made for one proof claims no other', () => {
	keepPendingToken('a.b.c');
	askPendingClaim();
	keepPendingToken('x.y.z');

	expect(readPendingToken()).toBe('x.y.z');
	expect(takePendingClaim()).toBe(false);
});

test('a used proof is forgotten', () => {
	keepPendingToken('a.b.c');
	askPendingClaim();
	forgetPendingToken();

	expect(readPendingToken()).toBe(null);
	expect(takePendingClaim()).toBe(false);
});

test('decodes what the proof says', () => {
	// {"address":"eve@proton.me","providers":["discord"],"canRegister":true}
	expect(decodePendingToken(
		'e30.eyJhZGRyZXNzIjoiZXZlQHByb3Rvbi5tZSIsInByb3ZpZGVycyI6WyJkaXNjb3Jk'
		+ 'Il0sImNhblJlZ2lzdGVyIjp0cnVlfQ.signature',
	)).toEqual({
		address: 'eve@proton.me',
		providers: ['discord'],
		canRegister: true,
	});
});
