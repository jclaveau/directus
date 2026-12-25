import type { Accountability, SchemaOverview } from '@directus/types';
import getDatabase from '../../database/index.js';
import { AuthenticationService } from '../../services/authentication.js';
import { refuseStaleReauthentication } from './reauthentication.js';

/**
 * 157 A, 313 A: a write of the account's TFA takes its password, and its OTP
 * once it has TFA (453 A); without a password, the session must hold a fresh
 * proof, which an account without a password can give through its provider.
 *
 * @throws InvalidCredentialsError on a wrong password
 * @throws InvalidOtpError on a missing or wrong OTP of an account with TFA
 * @throws ReauthenticationRequiredError without a password nor a fresh proof
 */
export async function proveAccountUser(
	accountability: Accountability,
	userId: string,
	schema: SchemaOverview,
	password: string | undefined,
	otp: string | undefined,
): Promise<void> {
	if (password) {
		await new AuthenticationService({ accountability, schema })
			.verifyPasswordAndOtp(userId, password, otp);

		return;
	}

	await refuseStaleReauthentication(getDatabase(), accountability, [userId]);
}

/**
 * 313 A, 465 A: enabling TFA takes the password alone, an account with TFA
 * being refused by the enable itself; without a password, the session must
 * hold a fresh proof.
 *
 * @throws InvalidCredentialsError on a wrong password
 * @throws ReauthenticationRequiredError without a password nor a fresh proof
 */
export async function proveAccountPassword(
	accountability: Accountability,
	userId: string,
	schema: SchemaOverview,
	password: string | undefined,
): Promise<void> {
	if (password) {
		await new AuthenticationService({ accountability, schema })
			.verifyPassword(userId, password);

		return;
	}

	await refuseStaleReauthentication(getDatabase(), accountability, [userId]);
}
