import { ErrorCode, ForbiddenError, isDirectusError } from '@directus/errors';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { SESSION_COOKIE_OPTIONS } from '../../constants.js';
import { readAddressProof } from './address-tokens.js';
import { toProviderLabel } from './provider-labels.js';

/** 452 A: the browser an SSO login minted a proof in holds its digest */
export const ADDRESS_PROOF_COOKIE_NAME = 'directus_address_proof';

function digestAddressProof(proof: string): string {
	return createHash('sha256')
		.update(proof)
		.digest('base64url');
}

/**
 * 452 A: the response of an SSO login that minted a proof of the identity it
 * logged in with, the error naming its `provider`, names that proof in an
 * httpOnly cookie, for verify-proven.
 */
export function setAddressProofCookie(res: Response, error: unknown): void {
	if (!isDirectusError<{ proof?: string; provider?: string }>(
		error,
		ErrorCode.AddressOnOtherAccount,
	) || error.extensions.proof === undefined
	|| error.extensions.provider === undefined) {
		return;
	}

	res.cookie(
		ADDRESS_PROOF_COOKIE_NAME,
		digestAddressProof(error.extensions.proof),
		{ ...SESSION_COOKIE_OPTIONS, maxAge: 5 * 60 * 1000 },
	);
}

/**
 * 452 A: a proof an SSO login minted is spent in the browser that got it.
 *
 * @throws ForbiddenError when the request's cookie names no such proof
 */
export function refuseAddressProofOfOtherBrowser(req: Request, proof: string): void {
	const { identity: proofIdentity } = readAddressProof(proof);

	if (proofIdentity === undefined) {
		return;
	}

	if (req.cookies?.[ADDRESS_PROOF_COOKIE_NAME] === digestAddressProof(proof)) {
		return;
	}

	const providerLabel = toProviderLabel(proofIdentity.kind);

	throw new ForbiddenError({
		reason: 'This proof was opened in another browser. Sign in with'
			+ ` ${providerLabel} again from this one.`,
	});
}
