import type { RestCommand } from '../../types.js';

/**
 * Proves the session's user again by the account's password, as a sensitive
 * write to the account asks within `REAUTHENTICATION_TTL`.
 *
 * @param password The password of the account.
 * @param otp The one-time password of an account with TFA.
 *
 * @returns Empty body.
 */
export const reauthenticate = <Schema>(
	password: string,
	otp?: string,
): RestCommand<void, Schema> => {
	return () => {
		return {
			path: '/auth/reauthenticate',
			method: 'POST',
			body: JSON.stringify(otp === undefined
				? { password }
				: { password, otp }),
		};
	};
};
