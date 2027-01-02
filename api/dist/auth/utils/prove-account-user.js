import database_default from "../../database/index.js";
import { AuthenticationService } from "../../services/authentication.js";
import { refuseStaleReauthentication } from "./reauthentication.js";

//#region src/auth/utils/prove-account-user.ts
/**
* 157 A, 313 A: a write of the account's TFA takes its password, and its OTP
* once it has TFA (453 A); without a password, the session must hold a fresh
* proof, which an account without a password can give through its provider.
*
* @throws InvalidCredentialsError on a wrong password
* @throws InvalidOtpError on a missing or wrong OTP of an account with TFA
* @throws ReauthenticationRequiredError without a password nor a fresh proof
*/
async function proveAccountUser(accountability, userId, schema, password, otp) {
	if (password) {
		await new AuthenticationService({
			accountability,
			schema
		}).verifyPasswordAndOtp(userId, password, otp);
		return;
	}
	await refuseStaleReauthentication(database_default(), accountability, [userId]);
}
/**
* 313 A, 465 A: enabling TFA takes the password alone, an account with TFA
* being refused by the enable itself; without a password, the session must
* hold a fresh proof.
*
* @throws InvalidCredentialsError on a wrong password
* @throws ReauthenticationRequiredError without a password nor a fresh proof
*/
async function proveAccountPassword(accountability, userId, schema, password) {
	if (password) {
		await new AuthenticationService({
			accountability,
			schema
		}).verifyPassword(userId, password);
		return;
	}
	await refuseStaleReauthentication(database_default(), accountability, [userId]);
}

//#endregion
export { proveAccountPassword, proveAccountUser };