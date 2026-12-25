import { ForbiddenError } from '@directus/errors';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
	readAddressVerification,
	readAddressProof,
	signAddressVerification,
	signAddressProof,
} from './address-tokens.js';

vi.mock('@directus/env', () => {
	return {
		useEnv: () => {
			return {
				SECRET: 'test-secret',
				EMAIL_VERIFICATION_TOKEN_TTL: '7d',
			};
		},
	};
});

vi.mock('../../utils/get-secret.js', () => ({ getSecret: () => 'test-secret' }));

beforeEach(() => {
	vi.useFakeTimers({ now: 1_764_460_800_250, toFake: ['Date'] });
});

afterEach(() => {
	vi.useRealTimers();
});

test('a verification token carries its account and address', () => {
	const verificationToken = signAddressVerification({
		user: 'ann',
		address: 'ann@example.com',
		flow: 'add',
	});

	expect(jwt.verify(verificationToken, 'test-secret')).toStrictEqual({
		user: 'ann',
		address: 'ann@example.com',
		flow: 'add',
		scope: 'email-verification',
		iat: 1_764_460_800.25,
		exp: 1_765_065_600,
		iss: 'directus',
	});

	expect(readAddressVerification(verificationToken)).toStrictEqual({
		user: 'ann',
		address: 'ann@example.com',
		flow: 'add',
		mailedAt: new Date(1_764_460_800_250),
	});
});

test('refuses another token as a verification', () => {
	const proofToken = signAddressProof({
		address: 'ann@example.com',
		providers: [],
		canRegister: false,
	}, '5m');

	expect(() => readAddressVerification(proofToken)).toThrow(
		new ForbiddenError({ reason: 'Not an email verification token' }),
	);
});

test('a proof token carries the proof of an SSO identity', () => {
	const proofToken = signAddressProof({
		address: 'ann@example.com',
		providers: ['google', 'email'],
		canRegister: true,
		takeBackTo: 'ann',
		identity: {
			kind: 'github',
			value: 'ann-sub',
			account: { first_name: 'Ann' },
		},
	}, '5m');

	expect(jwt.verify(proofToken, 'test-secret')).toStrictEqual({
		address: 'ann@example.com',
		providers: ['google', 'email'],
		canRegister: true,
		takeBackTo: 'ann',
		identity: {
			kind: 'github',
			value: 'ann-sub',
			account: { first_name: 'Ann' },
		},
		scope: 'address-proof',
		iat: 1_764_460_800,
		exp: 1_764_461_100,
		iss: 'directus',
	});

	expect(readAddressProof(proofToken)).toStrictEqual({
		address: 'ann@example.com',
		providers: ['google', 'email'],
		canRegister: true,
		takeBackTo: 'ann',
		identity: {
			kind: 'github',
			value: 'ann-sub',
			account: { first_name: 'Ann' },
		},
	});
});

test('a proof token of a mailbox proof has no identity', () => {
	expect(readAddressProof(signAddressProof({
		address: 'ann@example.com',
		providers: [],
		canRegister: false,
	}, '5m'))).toStrictEqual({
		address: 'ann@example.com',
		providers: [],
		canRegister: false,
	});
});

test('refuses another token as an address proof', () => {
	const verificationToken = signAddressVerification({
		user: 'ann',
		address: 'ann@example.com',
		flow: 'sign-up',
	});

	expect(() => readAddressProof(verificationToken)).toThrow(
		new ForbiddenError({ reason: 'Not an address proof token' }),
	);
});
