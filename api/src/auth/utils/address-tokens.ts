import { useEnv } from '@directus/env';
import { ForbiddenError } from '@directus/errors';
import jwt from 'jsonwebtoken';
import type { StringValue } from 'ms';
import { getSecret } from '../../utils/get-secret.js';
import { verifyJWT } from '../../utils/jwt.js';

const VERIFICATION_SCOPE = 'email-verification';
const PROOF_SCOPE = 'address-proof';

/** A link mailed to an address, proving its mailbox to the account `user` */
export type AddressVerification = {
	user: string;
	address: string;
	flow: 'sign-up' | 'add';
};

/**
 * 173.1 A: a proven address another account holds unverified, waiting for a
 * login to that account or for a new one.
 */
export type AddressProof = {
	address: string;
	/** The providers the account holding the address logs in with */
	providers: string[];
	/** The account that asked the address, by a link or an add */
	takeBackTo?: string;
	/** Whether public registration takes the address */
	canRegister: boolean;
	/** The SSO identity that proved it. Readable in the browser: no token */
	identity?: {
		kind: string;
		value: string;
		/** The fields a new account starts with, as `auth.create` left them */
		account?: Record<string, unknown>;
	};
};

export function signAddressVerification(
	addressVerification: AddressVerification,
): string {
	return jwt.sign(
		{
			...addressVerification,
			scope: VERIFICATION_SCOPE,
			// 180.2 A: to the millisecond, an `address_remove` is compared with it
			iat: Date.now() / 1000,
		},
		getSecret(),
		{
			expiresIn: useEnv()['EMAIL_VERIFICATION_TOKEN_TTL'] as StringValue | number,
			issuer: 'directus',
		},
	);
}

/** @throws ForbiddenError on a token signed for something else */
export function readAddressVerification(
	token: string,
): AddressVerification & { mailedAt: Date } {
	const { scope, user, address, flow, iat } = verifyJWT(token, getSecret()) as
		AddressVerification & { scope: string; iat: number };

	if (scope !== VERIFICATION_SCOPE) {
		throw new ForbiddenError({ reason: 'Not an email verification token' });
	}

	return { user, address, flow, mailedAt: new Date(iat * 1000) };
}

export function signAddressProof(
	addressProof: AddressProof,
	expiresIn: StringValue,
): string {
	return jwt.sign(
		{ ...addressProof, scope: PROOF_SCOPE },
		getSecret(),
		{ expiresIn, issuer: 'directus' },
	);
}

/** @throws ForbiddenError on a token signed for something else */
export function readAddressProof(token: string): AddressProof {
	const { scope, address, providers, takeBackTo, canRegister, identity }
		= verifyJWT(token, getSecret()) as AddressProof & { scope: string };

	if (scope !== PROOF_SCOPE) {
		throw new ForbiddenError({ reason: 'Not an address proof token' });
	}

	return {
		address,
		providers,
		canRegister,
		...takeBackTo !== undefined && { takeBackTo },
		...identity !== undefined && { identity },
	};
}
