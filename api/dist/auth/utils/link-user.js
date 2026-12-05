import { useEnv } from "@directus/env";
import { ForbiddenError } from "@directus/errors";

//#region src/auth/utils/link-user.ts
/**
* Point 4 A: the account a link started at `/users/me/identities/<provider>`
* adds its identity to, the one of the session the request is made from.
*
* @throws ForbiddenError without a logged-in session
*/
function readLinkSessionUser(req) {
	const sessionUser = req.accountability?.user;
	const sessionToken = req.cookies?.[useEnv()["SESSION_COOKIE_NAME"]];
	if (!sessionUser || !sessionToken || req.token !== sessionToken) throw new ForbiddenError({ reason: "Linking an identity requires a logged-in session" });
	return sessionUser;
}

//#endregion
export { readLinkSessionUser };