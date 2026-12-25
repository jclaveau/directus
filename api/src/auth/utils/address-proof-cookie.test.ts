import { ForbiddenError } from '@directus/errors';
import jwt from 'jsonwebtoken';
import { expect, test, vi } from 'vitest';
import {
	AddressOnOtherAccountError,
	ProofOfOtherBrowserError,
} from './address-errors.js';
import {
	refuseAddressProofOfOtherBrowser,
	setAddressProofCookie,
} from './address-proof-cookie.js';

vi.mock('@directus/env', () => {
	return {
		useEnv: () => {
			return {
				SECRET: 'test-secret',
				AUTH_MOCKOPENID_LABEL: 'Mock OpenID',
				SESSION_COOKIE_SECURE: true,
				SESSION_COOKIE_SAME_SITE: 'lax',
				SESSION_COOKIE_TTL: '1d',
				REFRESH_TOKEN_COOKIE_SECURE: true,
				REFRESH_TOKEN_COOKIE_SAME_SITE: 'None',
				REFRESH_TOKEN_COOKIE_DOMAIN: 'api.example.com',
				REFRESH_TOKEN_TTL: '7d',
			};
		},
	};
});

vi.mock('../../utils/get-secret.js', () => ({ getSecret: () => 'test-secret' }));

test.each([
	{
		authMode: 'session',
		options: {
			httpOnly: true,
			domain: undefined,
			maxAge: 300_000,
			secure: true,
			sameSite: 'lax',
		},
	},
	// 473 A: a front on another site than the api gets the refresh cookie back
	{
		authMode: 'cookie',
		options: {
			httpOnly: true,
			domain: 'api.example.com',
			maxAge: 300_000,
			secure: true,
			sameSite: 'None',
		},
	},
	{
		authMode: 'json',
		options: {
			httpOnly: true,
			domain: 'api.example.com',
			maxAge: 300_000,
			secure: true,
			sameSite: 'None',
		},
	},
])('an SSO login in $authMode mode names its proof in an httpOnly cookie', ({
	authMode,
	options,
}) => {
	const cookie = vi.fn();

	setAddressProofCookie({ cookie } as any, new AddressOnOtherAccountError({
		address: 'pat@example.com',
		providers: ['email'],
		proof: 'proof-of-rex',
		provider: 'mockopenid',
	}), authMode);

	expect(cookie.mock.calls).toStrictEqual([[
		'directus_address_proof',
		'tHi2BKEtlrUEo8iRJT_NLCa-hlojbEPS4Oncz-cSLDY',
		options,
	]]);
});

test.each([
	{
		title: 'a proof no SSO login minted',
		error: new AddressOnOtherAccountError({
			address: 'pat@example.com',
			providers: ['email'],
			proof: 'proof-of-a-mail',
		}),
	},
	{
		title: 'an error without a proof',
		error: new AddressOnOtherAccountError({
			address: 'pat@example.com',
			providers: ['email'],
		}),
	},
	{ title: 'another error', error: new ForbiddenError() },
])('sets no cookie for $title', ({ error }) => {
	const cookie = vi.fn();

	setAddressProofCookie({ cookie } as any, error, 'session');

	expect(cookie).not.toHaveBeenCalled();
});

test('refuses a proof of an SSO login from another browser', () => {
	const proof = jwt.sign({
		address: 'pat@example.com',
		providers: ['email'],
		canRegister: false,
		identity: { kind: 'mockopenid', value: 'rex-openid' },
		scope: 'address-proof',
	}, 'test-secret', { issuer: 'directus' });

	expect(() => refuseAddressProofOfOtherBrowser({ cookies: {} } as any, proof))
		.toThrow(new ProofOfOtherBrowserError({ provider: 'Mock OpenID' }));
});

test('takes a proof of an SSO login in the browser its cookie names', () => {
	const proof = jwt.sign({
		address: 'pat@example.com',
		providers: ['email'],
		canRegister: false,
		identity: { kind: 'mockopenid', value: 'rex-openid' },
		scope: 'address-proof',
	}, 'test-secret', { issuer: 'directus' });

	const cookie = vi.fn();

	setAddressProofCookie({ cookie } as any, new AddressOnOtherAccountError({
		address: 'pat@example.com',
		providers: ['email'],
		proof,
		provider: 'mockopenid',
	}), 'session');

	const proofCookies = { directus_address_proof: cookie.mock.calls[0]![1] };

	expect(refuseAddressProofOfOtherBrowser({ cookies: proofCookies } as any, proof))
		.toBeUndefined();
});

test('takes a proof no SSO login minted in any browser', () => {
	const proof = jwt.sign({
		address: 'pat@example.com',
		providers: ['email'],
		canRegister: true,
		scope: 'address-proof',
	}, 'test-secret', { issuer: 'directus' });

	expect(refuseAddressProofOfOtherBrowser({ cookies: {} } as any, proof))
		.toBeUndefined();
});
