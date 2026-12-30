//#region src/auth/utils/is-session-refused-error.d.ts
/**
 * Whether a refresh error means Directus refused the session: a 4xx with a
 * Directus errors body, other than 408 and 429. A network error, a 5xx or a
 * proxy page says nothing about the session, which stays stored.
 */
declare const isSessionRefusedError: (refreshError: unknown) => boolean;
//#endregion
export { isSessionRefusedError };
//# sourceMappingURL=is-session-refused-error.d.cts.map