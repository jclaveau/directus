import type { DirectusUserEmail } from '../../../schema/user-email.js';
import type { DirectusUserIdentity } from '../../../schema/user-identity.js';
import type { DirectusUser } from '../../../schema/user.js';
import type { RestCommand } from '../../types.js';
import { throwIfEmpty } from '../../utils/index.js';

/**
 * Invite a new user by email.
 *
 * @param email User email to invite.
 * @param role Role of the new user.
 * @param invite_url Provide a custom invite url which the link in the email will lead to. The invite token will be passed as a parameter.
 *
 * @returns Nothing
 */
export const inviteUser =
	<Schema>(email: string, role: string, invite_url?: string): RestCommand<void, Schema> =>
	() => ({
		path: `/users/invite`,
		method: 'POST',
		body: JSON.stringify({
			email,
			role,
			...(invite_url ? { invite_url } : {}),
		}),
	});

/**
 * Accept your invite. The invite user endpoint sends the email a link to the Admin App.
 *
 * @param token Accept invite token.
 * @param password Password for the user.
 *
 * @returns Nothing
 */
export const acceptUserInvite =
	<Schema>(token: string, password: string): RestCommand<void, Schema> =>
	() => ({
		path: `/users/invite/accept`,
		method: 'POST',
		body: JSON.stringify({
			token,
			password,
		}),
	});

/**
 * Register a new user.
 *
 * @param email The new user email.
 * @param password The new user password.
 * @param options Optional registration fields.
 *
 * @returns Nothing
 */
export const registerUser =
	<Schema>(
		email: string,
		password: string,
		options: { verification_url?: string; first_name?: string; last_name?: string } = {},
	): RestCommand<void, Schema> =>
	() => ({
		path: `/users/register/email`,
		method: 'POST',
		body: JSON.stringify({
			email,
			password,
			...options,
		}),
	});

/**
 * Verify an email address using a token sent to it, for a registered user as
 * for an added address. The token alone isn't enough: send the session of the
 * account it was sent for, or that account's password.
 *
 * @param token The token of the mailed link.
 * @param password The password of the account, without a session of it.
 *
 * @returns Nothing
 */
export const registerUserVerify =
	<Schema>(
		token: string,
		password?: string,
		otp?: string,
	): RestCommand<void, Schema> =>
	() => ({
		path: `/users/emails/verify`,
		method: 'POST',
		body: JSON.stringify({
			token,
			password,
			otp,
		}),
	});

/**
 * Open a new account with the address an `ADDRESS_ON_OTHER_ACCOUNT` error's
 * `proof` token proved. The address leaves the account that held it.
 *
 * @param proof The `proof` extension of the error.
 * @param password The password of the new account, needed when no SSO identity
 * proved the address.
 *
 * @returns The id of the new user
 */
export const registerUserWithProvenAddress = <Schema>(
	proof: string,
	password?: string,
): RestCommand<{ id: string }, Schema> => {
	return () => {
		return {
			path: `/users/register/proven-address`,
			method: 'POST',
			body: JSON.stringify({ proof, password }),
		};
	};
};

/**
 * Keep the account holding the address an `ADDRESS_ON_OTHER_ACCOUNT` error's
 * `proof` token proved: the address turns verified and the SSO identity that
 * proved it joins the account.
 *
 * @param proof The `proof` extension of the error.
 * @param password The password of the account, without a session of it.
 * @param otp The one-time password of an account with TFA, beside its password.
 *
 * @returns Nothing
 */
export const verifyProvenEmail = <Schema>(
	proof: string,
	password?: string,
	otp?: string,
): RestCommand<void, Schema> => {
	return () => {
		return {
			path: `/users/emails/verify-proven`,
			method: 'POST',
			body: JSON.stringify({ proof, password, otp }),
		};
	};
};

/**
 * Generates a secret and returns the URL to be used in an authenticator app.
 *
 * @param password The user's password; without it, the session must have
 * proved its user recently (`reauthenticate`).
 *
 * @returns A two-factor secret
 */
export const generateTwoFactorSecret = <Schema>(
	password?: string,
): RestCommand<{ secret: string; otpauth_url: string }, Schema> => {
	return () => {
		return {
			path: `/users/me/tfa/generate`,
			method: 'POST',
			body: JSON.stringify(password === undefined
				? {}
				: { password }),
		};
	};
};

/**
 * Adds a TFA secret to the user account.
 *
 * @param secret The TFA secret from tfa/generate.
 * @param otp OTP generated with the secret, to recheck if the user has a correct TFA setup
 * @param password The user's password; without it, the session must have
 * proved its user recently (`reauthenticate`).
 *
 * @returns Nothing
 */
export const enableTwoFactor = <Schema>(
	secret: string,
	otp: string,
	password?: string,
): RestCommand<void, Schema> => {
	return () => {
		return {
			path: `/users/me/tfa/enable`,
			method: 'POST',
			body: JSON.stringify(password === undefined
				? { secret, otp }
				: { secret, otp, password }),
		};
	};
};

/**
 * Disables two-factor authentication by removing the OTP secret from the user.
 *
 * @param otp One-time password generated by the authenticator app.
 *
 * @returns Nothing
 */
export const disableTwoFactor =
	<Schema>(otp: string): RestCommand<void, Schema> =>
	() => ({
		path: `/users/me/tfa/disable`,
		method: 'POST',
		body: JSON.stringify({ otp }),
	});

/**
 * Removes one of the authenticated user's identities. The api refuses to
 * remove a `mail-link` one, and the last one of an account with no address.
 *
 * @param identity The primary key of the identity.
 *
 * @returns Nothing
 * @throws Will throw if identity is empty
 */
export const deleteMyIdentity = <Schema>(
	identity: DirectusUserIdentity<Schema>['id'],
): RestCommand<void, Schema> => {
	return () => {
		throwIfEmpty(identity, 'Identity cannot be empty');

		return {
			path: `/users/me/identities/${identity}`,
			method: 'DELETE',
		};
	};
};

/**
 * Mails an address a link adding it to the authenticated user. No row is
 * written until the link is used: see `registerUserVerify`.
 *
 * @param address The address to add.
 * @param verification_url The page the link opens, the token as its parameter.
 *
 * @returns Nothing
 * @throws Will throw if address is empty
 */
export const mailMyEmailVerification = <Schema>(
	address: DirectusUserEmail<Schema>['address'],
	verification_url?: string,
): RestCommand<void, Schema> => {
	return () => {
		throwIfEmpty(address, 'Address cannot be empty');

		return {
			path: `/users/me/emails`,
			method: 'POST',
			body: JSON.stringify({ address, verification_url }),
		};
	};
};

/**
 * Takes back to the authenticated user the address an `ADDRESS_ON_OTHER_ACCOUNT`
 * error's `proof` token proved, when their own link or add asked it.
 *
 * @param proof The `proof` extension of the error.
 *
 * @returns Nothing
 * @throws Will throw if proof is empty
 */
export const takeBackUnverifiedEmail = <Schema>(
	proof: string,
): RestCommand<void, Schema> => {
	return () => {
		throwIfEmpty(proof, 'Proof cannot be empty');

		return {
			path: `/users/me/emails/take-back-unverified`,
			method: 'POST',
			body: JSON.stringify({ proof }),
		};
	};
};

/**
 * Updates one of the authenticated user's addresses: only `contact` is
 * patchable, the api refuses every other key.
 *
 * @param email The primary key of the address.
 * @param item The address's changed keys.
 *
 * @returns Nothing
 * @throws Will throw if email is empty
 */
export const updateMyEmail = <Schema>(
	email: DirectusUserEmail<Schema>['id'],
	item: Pick<Partial<DirectusUserEmail<Schema>>, 'contact'>,
): RestCommand<void, Schema> => {
	return () => {
		throwIfEmpty(email, 'Email cannot be empty');

		return {
			path: `/users/me/emails/${email}`,
			method: 'PATCH',
			body: JSON.stringify(item),
		};
	};
};

/**
 * Removes one of the authenticated user's addresses. The api refuses to
 * remove the contact one and the last one.
 *
 * @param email The primary key of the address.
 *
 * @returns Nothing
 * @throws Will throw if email is empty
 */
export const deleteMyEmail = <Schema>(
	email: DirectusUserEmail<Schema>['id'],
): RestCommand<void, Schema> => {
	return () => {
		throwIfEmpty(email, 'Email cannot be empty');

		return {
			path: `/users/me/emails/${email}`,
			method: 'DELETE',
		};
	};
};

/**
 * Mails an address a link adding it to a user. Admins only.
 *
 * @param user The primary key of the user.
 * @param address The address to add.
 * @param verification_url The page the link opens, the token as its parameter.
 *
 * @returns Nothing
 * @throws Will throw if user or address is empty
 */
export const mailUserEmailVerification = <Schema>(
	user: DirectusUser<Schema>['id'],
	address: DirectusUserEmail<Schema>['address'],
	verification_url?: string,
): RestCommand<void, Schema> => {
	return () => {
		throwIfEmpty(user, 'User cannot be empty');
		throwIfEmpty(address, 'Address cannot be empty');

		return {
			path: `/users/${user}/emails`,
			method: 'POST',
			body: JSON.stringify({ address, verification_url }),
		};
	};
};

/**
 * Lists the providers whose login may prove the address: those hosting its
 * mail first, then those vouching an address.
 *
 * @param address The address to prove.
 *
 * @returns The names of the providers
 */
export const readEmailProvingProviders = <Schema>(
	address: string,
): RestCommand<string[], Schema> => {
	return () => {
		return {
			path: '/users/me/emails/proving-providers',
			method: 'GET',
			params: { address },
		};
	};
};
