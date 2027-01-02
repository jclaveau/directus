import { ref } from 'vue';

/** 188 A: the channel the SSO proof's popup tells the Studio its result by */
export const REAUTHENTICATION_CHANNEL = 'directus-reauthentication';

/** 188 A: the proof the dialog asks for, null while none is asked */
export const pendingProof = ref<Promise<boolean> | null>(null);

let settlePendingProof: ((proofGiven: boolean) => void) | null = null;

/**
 * 188 A: one dialog for every write refused meanwhile; true once the session
 * proved its user again, false when the dialog is cancelled
 */
export function requestReauthentication(): Promise<boolean> {
	pendingProof.value ??= new Promise((resolve) => {
		settlePendingProof = resolve;
	});

	return pendingProof.value;
}

export function settleReauthentication(proofGiven: boolean): void {
	settlePendingProof?.(proofGiven);
	settlePendingProof = null;
	pendingProof.value = null;
}
