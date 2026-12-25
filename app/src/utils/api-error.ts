import type { RequestError } from '@/api';
import { translateAPIError } from '@/lang';

export type ApiErrorDetails = {
	message: string;
	extensions: {
		code: string;
		reason?: string;
		/** The providers the account logs in with */
		providers?: string[];
		/** Proves an address another account holds */
		proof?: string;
	};
};

// Their message tells the user what to do, their code alone does not
const TELLING_CODES = [
	'ACCOUNT_LOGIN_REQUIRED',
	'ADDRESS_NOT_PROVIDED',
	'ADDRESS_NOT_VOUCHED',
	'ADDRESS_ON_OTHER_ACCOUNT',
	'PROOF_OF_OTHER_BROWSER',
];

/** The first error of a refused api or sdk request, null on another failure */
export function readApiError(error: unknown): ApiErrorDetails | null {
	const apiErrors = (error as any)?.response?.data?.errors
		?? (error as any)?.errors;

	return apiErrors?.[0] ?? null;
}

export function describeApiError(error: unknown): string {
	const apiError = readApiError(error);

	if (apiError?.extensions?.reason) {
		return apiError.extensions.reason.replace(/\.?$/, '.');
	}

	if (apiError && TELLING_CODES.includes(apiError.extensions?.code)) {
		return apiError.message;
	}

	return translateAPIError(apiError?.extensions?.code ?? error as RequestError);
}
