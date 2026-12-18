/** The front pages a mail or a redirect links to, never /admin */
export const USER_PAGE_URL_VAR_NAMES = [
	'USER_RESET_PASSWORD_URL',
	'USER_VERIFY_EMAIL_URL',
	'USER_ACCEPT_INVITE_URL',
	'USER_LOGIN_URL',
	'USER_ACCOUNT_URL',
] as const;

export type UserPageUrlVarName = typeof USER_PAGE_URL_VAR_NAMES[number];

export function toMissingPageUrlMessage(pageVarName: UserPageUrlVarName): string {
	return `${pageVarName} is required, or USER_URLS_FALL_BACK_TO_ADMIN: true`;
}
