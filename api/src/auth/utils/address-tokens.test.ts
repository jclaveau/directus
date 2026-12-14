import { ForbiddenError } from '@directus/errors';
import jwt from 'jsonwebtoken';
import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
	listAccountProviders,
	readAddressVerification,
	readPendingAddress,
	signAddressVerification,
	signPendingAddress,
} from './address-tokens.js';

vi.mock('@directus/env', () => {
	return {
		useEnv: () => {
			return {
				SECRET: 'test-secret',
				EMAIL_VERIFICATION_TOKEN_TTL: '7d',
				AUTH_PROVIDERS: ['google', 'email', 'staff'],
				AUTH_EMAIL_PROTOCOL: 'password',
				AUTH_STAFF_PROTOCOL: 'password',
			};
		},
	};
});

vi.mock('../../utils/get-secret.js', () => ({ getSecret: () => 'test-secret' }));

vi.mock('../auth-providers.js', () => {
	return {
		findProviderNameByKind: (kind: string) => {
			return { google: 'google', default: 'email' }[kind];
		},
	};
});

const mockedKnex = knex.default({ client: MockClient, dialect: 'pg' });
const knexTracker = createTracker(mockedKnex);

beforeEach(() => {
	vi.useFakeTimers({ now: 1_764_460_800_250, toFake: ['Date'] });
});

afterEach(() => {
	vi.useRealTimers();
	knexTracker.reset();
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
	const pendingToken = signPendingAddress({
		address: 'ann@example.com',
		providers: [],
		canRegister: false,
	}, '5m');

	expect(() => readAddressVerification(pendingToken)).toThrow(
		new ForbiddenError({ reason: 'Not an email verification token' }),
	);
});

test('a pending token carries the proof of an SSO identity', () => {
	const pendingToken = signPendingAddress({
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

	expect(jwt.verify(pendingToken, 'test-secret')).toStrictEqual({
		address: 'ann@example.com',
		providers: ['google', 'email'],
		canRegister: true,
		takeBackTo: 'ann',
		identity: {
			kind: 'github',
			value: 'ann-sub',
			account: { first_name: 'Ann' },
		},
		scope: 'pending-address',
		iat: 1_764_460_800,
		exp: 1_764_461_100,
		iss: 'directus',
	});

	expect(readPendingAddress(pendingToken)).toStrictEqual({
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

test('a pending token of a mailbox proof has no identity', () => {
	expect(readPendingAddress(signPendingAddress({
		address: 'ann@example.com',
		providers: [],
		canRegister: false,
	}, '5m'))).toStrictEqual({
		address: 'ann@example.com',
		providers: [],
		canRegister: false,
	});
});

test('refuses another token as a pending address', () => {
	const verificationToken = signAddressVerification({
		user: 'ann',
		address: 'ann@example.com',
		flow: 'sign-up',
	});

	expect(() => readPendingAddress(verificationToken)).toThrow(
		new ForbiddenError({ reason: 'Not a pending address token' }),
	);
});

test.each([
	{
		title: 'its identities, then its first password provider',
		identityRows: [{ kind: 'google' }, { kind: 'removed' }, { kind: 'google' }],
		accountRow: { password: 'hash' },
		providerNames: ['google', 'email'],
	},
	{
		title: 'a password provider once',
		identityRows: [{ kind: 'default' }],
		accountRow: { password: 'hash' },
		providerNames: ['email'],
	},
	{
		title: 'no password provider without a password',
		identityRows: [{ kind: 'google' }],
		accountRow: { password: null },
		providerNames: ['google'],
	},
	{
		title: 'none of an account that is gone',
		identityRows: [],
		accountRow: undefined,
		providerNames: [],
	},
])('listAccountProviders names $title', async (
	{ identityRows, accountRow, providerNames },
) => {
	knexTracker.on.select('directus_user_identities').response(identityRows);
	knexTracker.on.select('directus_users').response(accountRow);

	expect(await listAccountProviders(mockedKnex, 'ann'))
		.toStrictEqual(providerNames);

	expect(knexTracker.history.select[0]!.sql).toBe(
		'select "kind" from "directus_user_identities" where "user" = $1'
		+ ' order by "date_created" asc, "id" asc',
	);

	expect(knexTracker.history.select[0]!.bindings).toStrictEqual(['ann']);
});
