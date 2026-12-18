import { useEnv } from '@directus/env';
import { ForbiddenError } from '@directus/errors';
import jwt from 'jsonwebtoken';
import type { Knex } from 'knex';
import type { StringValue } from 'ms';
import { getSecret } from '../../utils/get-secret.js';
import { verifyJWT } from '../../utils/jwt.js';
import { findProviderNameByKind } from '../auth-providers.js';
import { listPasswordProviderNames } from './provider-labels.js';
import {
	IDENTITIES_COLLECTION,
	MAIL_LINK_IDENTITY_KIND,
} from './user-identities.js';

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

/**
 * The names of the configured providers an account logs in with, the password
 * one last: `['google', 'email']`.
 */
export async function listAccountProviders(
	knex: Knex,
	userId: string,
): Promise<string[]> {
	const identityRows: { kind: string }[] = await knex
		.select('kind')
		.from(IDENTITIES_COLLECTION)
		.where('user', userId)
		// f: a mail-link identity logs in to nothing
		.whereNot('kind', MAIL_LINK_IDENTITY_KIND)
		.orderBy([
			{ column: 'date_created', order: 'asc' },
			{ column: 'id', order: 'asc' },
		]);

	const providerNames = identityRows
		.map(({ kind }) => findProviderNameByKind(kind))
		.filter((providerName) => providerName !== undefined);

	const accountRow: { password: string | null } | undefined = await knex
		.select('password')
		.from('directus_users')
		.where('id', userId)
		.first();

	const passwordProviderNames = accountRow?.password
		? listPasswordProviderNames().slice(0, 1)
		: [];

	return [...new Set([...providerNames, ...passwordProviderNames])];
}
