import { Url } from "./url.js";
import { useEnv } from "@directus/env";

//#region src/utils/staff-mail-admin-url.ts
/** A staff mail's /admin page, linked only under USER_URLS_FALL_BACK_TO_ADMIN */
function toStaffMailAdminUrl(adminPath) {
	const env = useEnv();
	if (env["USER_URLS_FALL_BACK_TO_ADMIN"] !== true) return null;
	return new Url(env["PUBLIC_URL"]).addPath("admin", ...adminPath).toString();
}

//#endregion
export { toStaffMailAdminUrl };