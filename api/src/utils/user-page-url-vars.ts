/**
 * The front pages a mail or a redirect links to, never /admin, each with the
 * /admin page of upstream USER_URLS_FALL_BACK_TO_ADMIN links to instead
 */
export const ADMIN_PATH_BY_USER_PAGE = {
	USER_RESET_PASSWORD_URL: 'reset-password',
	USER_VERIFY_EMAIL_URL: 'verify-email',
	USER_ACCEPT_INVITE_URL: 'accept-invite',
	USER_LOGIN_URL: 'login',
	USER_ACCOUNT_URL: 'users',
} as const;

export type UserPageUrlVarName = keyof typeof ADMIN_PATH_BY_USER_PAGE;

export const USER_PAGE_URL_VAR_NAMES = Object.keys(
	ADMIN_PATH_BY_USER_PAGE,
) as UserPageUrlVarName[];

export function toMissingPageUrlMessage(pageVarName: UserPageUrlVarName): string {
	return `${pageVarName} is required, or USER_URLS_FALL_BACK_TO_ADMIN: true`;
}
