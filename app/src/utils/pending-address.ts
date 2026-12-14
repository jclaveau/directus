import { jwtPayload } from '@/utils/jwt-payload';

/** What the signed proof of an address another account holds lets read */
export type PendingAddress = {
	address: string;
	/** The providers the account holding the address logs in with */
	providers: string[];
	canRegister: boolean;
	/** The account that asked the address, by a link or an add */
	takeBackTo?: string;
	/** The external login that proved it */
	identity?: { kind: string; value: string };
};

const PENDING_KEY = 'pending-address';
const CLAIM_KEY = 'pending-address-claim';

export function toPendingPage(pendingToken: string) {
	return { path: '/pending-address', hash: `#pending=${pendingToken}` };
}

/** The proof an external login's redirect carries: `#pending=<token>` */
export function readPendingHash(locationHash: string): string | null {
	return new URLSearchParams(locationHash.slice(1)).get('pending');
}

/** Kept for the tab: logging in to the account leaves the page */
export function keepPendingToken(pendingToken: string): void {
	sessionStorage.setItem(PENDING_KEY, pendingToken);
	sessionStorage.removeItem(CLAIM_KEY);
}

export function readPendingToken(): string | null {
	return sessionStorage.getItem(PENDING_KEY);
}

/** The user chose to log in to that account: the login back may claim */
export function askPendingClaim(): void {
	sessionStorage.setItem(CLAIM_KEY, 'true');
}

/** Whether that choice was made, once: a pasted link never claims by itself */
export function takePendingClaim(): boolean {
	const claimAsked = sessionStorage.getItem(CLAIM_KEY) === 'true';
	sessionStorage.removeItem(CLAIM_KEY);

	return claimAsked;
}

export function forgetPendingToken(): void {
	sessionStorage.removeItem(PENDING_KEY);
	sessionStorage.removeItem(CLAIM_KEY);
}

export function decodePendingToken(pendingToken: string): PendingAddress {
	return jwtPayload(pendingToken) as PendingAddress;
}
