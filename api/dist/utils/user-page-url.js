import isUrlAllowed from "./is-url-allowed.js";
import { Url } from "./url.js";
import { ADMIN_PATH_BY_USER_PAGE, toMissingPageUrlMessage } from "./user-page-url-vars.js";
import { useEnv } from "@directus/env";

//#region src/utils/user-page-url.ts
/**
* The page its variable names, else the /admin page of upstream under
* USER_URLS_FALL_BACK_TO_ADMIN.
*
* @param adminSubPath what follows that /admin page, a user's id
* @throws Error when neither is set, which the boot refuses first
*/
function toUserPageUrl(pageVarName, ...adminSubPath) {
	const env = useEnv();
	const pageUrl = env[pageVarName];
	if (typeof pageUrl === "string" && pageUrl !== "") return new Url(pageUrl);
	if (env["USER_URLS_FALL_BACK_TO_ADMIN"] === true) return new Url(env["PUBLIC_URL"]).addPath("admin", ADMIN_PATH_BY_USER_PAGE[pageVarName], ...adminSubPath);
	throw new Error(toMissingPageUrlMessage(pageVarName));
}
/** A url the allow list holds, or the page its variable names */
function isUrlAllowedOrUserPage(url, allowList, pageVarName) {
	const pageUrl = useEnv()[pageVarName];
	if (typeof pageUrl === "string" && pageUrl !== "" && url === pageUrl) return true;
	return isUrlAllowed(url, allowList);
}

//#endregion
export { isUrlAllowedOrUserPage, toUserPageUrl };