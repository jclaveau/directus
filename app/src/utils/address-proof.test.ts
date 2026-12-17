import { beforeEach, expect, test } from 'vitest';

import {
	askProofClaim,
	decodeProofToken,
	forgetProofToken,
	keepProofToken,
	readProofHash,
	readProofToken,
	takeProofClaim,
	toAddressProofPage,
} from './address-proof';

beforeEach(() => {
	sessionStorage.clear();
});

test('the fragment carries the proof to its page and back', () => {
	expect(toAddressProofPage('a.b.c'))
		.toEqual({ path: '/address-proof', hash: '#proof=a.b.c' });

	expect(readProofHash('#proof=a.b.c')).toBe('a.b.c');
	expect(readProofHash('#section')).toBe(null);
	expect(readProofHash('')).toBe(null);
});

test('a choice to log in claims once', () => {
	keepProofToken('a.b.c');
	expect(takeProofClaim()).toBe(false);

	askProofClaim();
	expect(takeProofClaim()).toBe(true);
	expect(takeProofClaim()).toBe(false);
	expect(readProofToken()).toBe('a.b.c');
});

test('a choice made for one proof claims no other', () => {
	keepProofToken('a.b.c');
	askProofClaim();
	keepProofToken('x.y.z');

	expect(readProofToken()).toBe('x.y.z');
	expect(takeProofClaim()).toBe(false);
});

test('a used proof is forgotten', () => {
	keepProofToken('a.b.c');
	askProofClaim();
	forgetProofToken();

	expect(readProofToken()).toBe(null);
	expect(takeProofClaim()).toBe(false);
});

test('decodes what the proof says', () => {
	// {"address":"eve@proton.me","providers":["discord"],"canRegister":true}
	expect(decodeProofToken(
		'e30.eyJhZGRyZXNzIjoiZXZlQHByb3Rvbi5tZSIsInByb3ZpZGVycyI6WyJkaXNjb3Jk'
		+ 'Il0sImNhblJlZ2lzdGVyIjp0cnVlfQ.signature',
	)).toEqual({
		address: 'eve@proton.me',
		providers: ['discord'],
		canRegister: true,
	});
});
