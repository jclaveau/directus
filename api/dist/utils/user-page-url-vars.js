//#region src/utils/user-page-url-vars.ts
/** The front pages a mail or a redirect links to, never /admin */
const USER_PAGE_URL_VAR_NAMES = [
	"USER_RESET_PASSWORD_URL",
	"USER_VERIFY_EMAIL_URL",
	"USER_ACCEPT_INVITE_URL",
	"USER_LOGIN_URL",
	"USER_ACCOUNT_URL"
];
function toMissingPageUrlMessage(pageVarName) {
	return `${pageVarName} is required, or USER_URLS_FALL_BACK_TO_ADMIN: true`;
}

//#endregion
export { USER_PAGE_URL_VAR_NAMES, toMissingPageUrlMessage };