import { readApiError } from '@/utils/api-error';
import { jwtPayload } from '@/utils/jwt-payload';

/** What the signed proof of an address another account holds lets read */
export type AddressProof = {
	address: string;
	/** The providers the account holding the address logs in with */
	providers: string[];
	canRegister: boolean;
	/** The account that asked the address, by a link or an add */
	takeBackTo?: string;
	/** The external login that proved it */
	identity?: { kind: string; value: string };
};

const PROOF_KEY = 'address-proof';
const CLAIM_KEY = 'address-proof-claim';

export function toAddressProofPage(proofToken: string) {
	return { path: '/address-proof', hash: `#proof=${proofToken}` };
}

/** The page for the proof a refused request answers, null without one */
export function readAddressProofPage(error: unknown) {
	const proofToken = readApiError(error)?.extensions?.proof;

	return proofToken === undefined
		? null
		: toAddressProofPage(proofToken);
}

/** The proof an external login's redirect carries: `#proof=<token>` */
export function readProofHash(locationHash: string): string | null {
	return new URLSearchParams(locationHash.slice(1)).get('proof');
}

/** Kept for the tab: logging in to the account leaves the page */
export function storeProofToken(proofToken: string): void {
	sessionStorage.setItem(PROOF_KEY, proofToken);
	sessionStorage.removeItem(CLAIM_KEY);
}

export function retrieveProofToken(): string | null {
	return sessionStorage.getItem(PROOF_KEY);
}

/** The user chose to log in to that account: the login back may claim */
export function storeProofClaim(): void {
	sessionStorage.setItem(CLAIM_KEY, 'true');
}

/** Whether that choice was made, once: a pasted link never claims by itself */
export function retrieveProofClaim(): boolean {
	const claimAsked = sessionStorage.getItem(CLAIM_KEY) === 'true';
	sessionStorage.removeItem(CLAIM_KEY);

	return claimAsked;
}

export function clearProofToken(): void {
	sessionStorage.removeItem(PROOF_KEY);
	sessionStorage.removeItem(CLAIM_KEY);
}

export function decodeProofToken(proofToken: string): AddressProof {
	return jwtPayload(proofToken) as AddressProof;
}
