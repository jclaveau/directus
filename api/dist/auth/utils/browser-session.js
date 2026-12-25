import database_default from "../../database/index.js";
import { refuseStaleReauthentication } from "./reauthentication.js";
import { createDefaultAccountability } from "../../permissions/utils/create-default-accountability.js";
import { useEnv } from "@directus/env";
import { ForbiddenError } from "@directus/errors";

//#region src/auth/utils/browser-session.ts
const LINK_SESSION_REFUSAL = "Linking an identity requires a logged-in session";
/**
* Point 4 A: the account a link started at `/users/me/identities/<provider>`
* adds its identity to, the one of the session the request is made from.
*
* 157 A: the session must have proved its user within REAUTHENTICATION_TTL.
*
* @throws ForbiddenError without a logged-in session
* @throws ReauthenticationRequiredError when the session proved nothing lately
*/
async function readProvenLinkUser(req) {
	return (await readProvenLinkSession(req)).user;
}
/**
* The session a link starts from, once it proved its user within
* REAUTHENTICATION_TTL (157 A); its login is the one the callback asks (451 A).
*
* @throws ForbiddenError without a logged-in session
* @throws ReauthenticationRequiredError when the session proved nothing lately
*/
async function readProvenLinkSession(req) {
	const browserSession = await readBrowserSession(req, LINK_SESSION_REFUSAL);
	await refuseStaleReauthentication(database_default(), {
		...createDefaultAccountability(),
		user: browserSession.user,
		session: browserSession.token
	}, [browserSession.user]);
	return browserSession;
}
/**
* The session a browser flow starts from (a link, a reauthenticate). Point
* 134 A: the session cookie's, else the refresh-token cookie's unexpired
* session of an active user, which an SDK in `cookie` mode holds alone.
*
* @throws ForbiddenError naming `refusalReason` without a logged-in session
*/
async function readBrowserSession(req, refusalReason) {
	const env = useEnv();
	const sessionUser = req.accountability?.user;
	const sessionCookie = req.cookies?.[env["SESSION_COOKIE_NAME"]];
	const sessionToken = req.accountability?.session;
	if (sessionUser && sessionToken && sessionCookie && req.token === sessionCookie) return {
		user: sessionUser,
		token: sessionToken
	};
	const refreshToken = req.cookies?.[env["REFRESH_TOKEN_COOKIE_NAME"]];
	if (typeof refreshToken === "string" && refreshToken !== "") {
		const refreshSession = await database_default().select("s.user").from("directus_sessions AS s").join("directus_users AS u", "s.user", "u.id").where("s.token", refreshToken).andWhere("s.expires", ">=", /* @__PURE__ */ new Date()).andWhere("u.status", "active").first();
		if (refreshSession !== void 0) return {
			user: refreshSession.user,
			token: refreshToken
		};
	}
	throw new ForbiddenError({ reason: refusalReason });
}

//#endregion
export { LINK_SESSION_REFUSAL, readBrowserSession, readProvenLinkSession, readProvenLinkUser };