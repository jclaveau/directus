import { beforeEach, expect, test } from 'vitest';

import {
	clearProofToken,
	decodeProofToken,
	readProofHash,
	retrieveProofClaim,
	retrieveProofToken,
	storeProofClaim,
	storeProofToken,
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
	storeProofToken('a.b.c');
	expect(retrieveProofClaim()).toBe(false);

	storeProofClaim();
	expect(retrieveProofClaim()).toBe(true);
	expect(retrieveProofClaim()).toBe(false);
	expect(retrieveProofToken()).toBe('a.b.c');
});

test('a choice made for one proof claims no other', () => {
	storeProofToken('a.b.c');
	storeProofClaim();
	storeProofToken('x.y.z');

	expect(retrieveProofToken()).toBe('x.y.z');
	expect(retrieveProofClaim()).toBe(false);
});

test('a used proof is forgotten', () => {
	storeProofToken('a.b.c');
	storeProofClaim();
	clearProofToken();

	expect(retrieveProofToken()).toBe(null);
	expect(retrieveProofClaim()).toBe(false);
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
