import { RestCommand } from "../../types.cjs";

//#region src/rest/commands/auth/reauthenticate.d.ts

/**
 * Proves the session's user again by the account's password, as a sensitive
 * write to the account asks within `REAUTHENTICATION_TTL`.
 *
 * @param password The password of the account.
 * @param otp The one-time password of an account with TFA.
 *
 * @returns Empty body.
 */
declare const reauthenticate: <Schema>(password: string, otp?: string) => RestCommand<void, Schema>;
//#endregion
export { reauthenticate };
//# sourceMappingURL=reauthenticate.d.cts.map