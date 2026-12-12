import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from "../constants.js";
import { useLogger } from "../logger/index.js";
import database_default from "../database/index.js";
import { getSecret } from "../utils/get-secret.js";
import { recordReauthentication } from "./utils/reauthentication.js";
import { AuthenticationService } from "../services/authentication.js";
import { Url } from "../utils/url.js";
import { createDefaultAccountability } from "../permissions/utils/create-default-accountability.js";
import { verifyJWT } from "../utils/jwt.js";
import async_handler_default from "../utils/async-handler.js";
import { getIPFromReq } from "../utils/get-ip-from-req.js";
import { respond } from "../middleware/respond.js";
import { getAuthProvider } from "../auth.js";
import { checkCallbackRateLimit } from "../middleware/rate-limiter-auth.js";
import { isLoginRedirectAllowed } from "../utils/is-login-redirect-allowed.js";
import { readBrowserSession, readLinkSessionUser } from "./utils/link-user.js";
import { toFlowCookieName } from "./utils/sso-purpose.js";
import { useEnv } from "@directus/env";
import { ErrorCode, InvalidCredentialsError, InvalidPayloadError, isDirectusError } from "@directus/errors";
import express, { Router } from "express";
import jwt from "jsonwebtoken";

//#region src/auth/sso-auth-router.ts
/**
* Point 53 A: the login, link, register and reauthenticate (160 A) router
* of an oauth2 or openid provider, `protocolName` naming its cookie and its
* logs; each protocol keeps its own token exchange.
*/
function createSsoAuthRouter(providerName, protocolName, flowPurpose) {
	const router = Router();
	const env = useEnv();
	const cookieName = toFlowCookieName(protocolName, providerName, flowPurpose);
	/**
	* Signs the flow's cookie and sends the browser to the provider. Point 26 C:
	* a link's account is the one its cookie names, the INVALID_TOKEN retry
	* signs it again rather than reading a session.
	*/
	const startFlow = async (res, flowCookiePayload) => {
		const provider = getAuthProvider(providerName);
		const codeVerifier = provider.generateCodeVerifier();
		const token = jwt.sign({
			verifier: codeVerifier,
			...flowCookiePayload
		}, getSecret(), {
			expiresIn: env[`AUTH_${providerName.toUpperCase()}_LOGIN_TIMEOUT`] ?? "5m",
			issuer: "directus"
		});
		res.cookie(cookieName, token, {
			httpOnly: true,
			sameSite: "lax"
		});
		try {
			return res.redirect(await provider.generateAuthUrl(codeVerifier, flowCookiePayload.prompt, flowPurpose));
		} catch {
			return res.redirect(new Url(env["PUBLIC_URL"]).addPath("admin", "login").setQuery("reason", ErrorCode.ServiceUnavailable).toString());
		}
	};
	router.get("/", checkCallbackRateLimit, async_handler_default(async (req, res) => {
		const redirect = req.query["redirect"];
		let linkUserId = null;
		let sessionToken;
		if (flowPurpose === "link") linkUserId = await readLinkSessionUser(req);
		if (flowPurpose === "reauthenticate") {
			const browserSession = await readBrowserSession(req, "Confirming it is you requires a logged-in session");
			linkUserId = browserSession.user;
			sessionToken = browserSession.token;
		}
		if (isLoginRedirectAllowed(redirect, providerName) === false) throw new InvalidPayloadError({ reason: `URL ${JSON.stringify(redirect)} can't be used to redirect after login` });
		return await startFlow(res, {
			redirect,
			prompt: !!req.query["prompt"],
			linkUserId,
			...sessionToken !== void 0 && { sessionToken }
		});
	}), respond);
	router.post("/callback", express.urlencoded({ extended: false }), (req, res) => {
		res.redirect(303, `./callback?${new URLSearchParams(req.body)}`);
	}, respond);
	router.get("/callback", checkCallbackRateLimit, async_handler_default(async (req, res, next) => {
		const logger = useLogger();
		let tokenData;
		try {
			tokenData = verifyJWT(req.cookies[cookieName], getSecret());
		} catch (e) {
			logger.warn(e, `[${protocolName}:${providerName}] Couldn't verify the flow cookie`);
			const url = new Url(env["PUBLIC_URL"]).addPath("admin", "login");
			return res.redirect(`${url.toString()}?reason=${ErrorCode.InvalidCredentials}`);
		}
		const { verifier, redirect, prompt, linkUserId, sessionToken } = tokenData;
		const accountability = createDefaultAccountability({ ip: getIPFromReq(req) });
		const userAgent = req.get("user-agent")?.substring(0, 1024);
		if (userAgent) accountability.userAgent = userAgent;
		const origin = req.get("origin");
		if (origin) accountability.origin = origin;
		const authenticationService = new AuthenticationService({
			accountability,
			schema: req.schema
		});
		const authMode = env[`AUTH_${providerName.toUpperCase()}_MODE`] ?? "session";
		const callbackPayload = {
			code: req.query["code"],
			codeVerifier: verifier,
			state: req.query["state"],
			iss: req.query["iss"]
		};
		let authResponse;
		try {
			res.clearCookie(cookieName);
			if (flowPurpose === "link") {
				const linkedIdentity = await getAuthProvider(providerName).getIdentity(callbackPayload, {
					purpose: "link",
					linkUserId: linkUserId ?? null
				});
				if (redirect) return res.redirect(redirect);
				res.locals["payload"] = { data: { id: linkedIdentity.id } };
				return next();
			}
			if (flowPurpose === "reauthenticate") {
				if (!linkUserId || !sessionToken) throw new InvalidCredentialsError();
				await getAuthProvider(providerName).getIdentity(callbackPayload, {
					purpose: "reauthenticate",
					linkUserId
				});
				await recordReauthentication(database_default(), sessionToken, linkUserId);
				if (redirect) return res.redirect(redirect);
				return next();
			}
			authResponse = await authenticationService.login(providerName, callbackPayload, {
				session: authMode === "session",
				purpose: flowPurpose
			});
		} catch (error) {
			if (isDirectusError(error, ErrorCode.InvalidToken) && !prompt) {
				if (flowPurpose === "link" || flowPurpose === "reauthenticate") return await startFlow(res, {
					redirect,
					prompt: true,
					linkUserId: linkUserId ?? null,
					...sessionToken !== void 0 && { sessionToken }
				});
				const redirectQuery = redirect ? `redirect=${redirect}&` : "";
				return res.redirect(`./?${redirectQuery}prompt=true`);
			}
			if (redirect) {
				let reason = "UNKNOWN_EXCEPTION";
				let pendingFragment = "";
				if (isDirectusError(error)) {
					reason = error.code;
					if (isDirectusError(error, ErrorCode.AddressOnOtherAccount) && error.extensions.pending !== void 0) pendingFragment = `#pending=${error.extensions.pending}`;
				} else logger.warn(error, `[${protocolName}:${providerName}] Unexpected error during the login`);
				return res.redirect(`${redirect.split("?")[0]}?reason=${reason}${pendingFragment}`);
			}
			logger.warn(error, `[${protocolName}:${providerName}] Unexpected error during the login`);
			throw error;
		}
		const { accessToken, refreshToken, expires } = authResponse;
		if (redirect) {
			if (authMode === "session") res.cookie(env["SESSION_COOKIE_NAME"], accessToken, SESSION_COOKIE_OPTIONS);
			else res.cookie(env["REFRESH_TOKEN_COOKIE_NAME"], refreshToken, REFRESH_COOKIE_OPTIONS);
			return res.redirect(redirect);
		}
		res.locals["payload"] = { data: {
			access_token: accessToken,
			refresh_token: refreshToken,
			expires
		} };
		next();
	}), respond);
	return router;
}

//#endregion
export { createSsoAuthRouter };