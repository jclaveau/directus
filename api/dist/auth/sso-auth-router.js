import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from "../constants.js";
import { useLogger } from "../logger/index.js";
import async_handler_default from "../utils/async-handler.js";
import { getIPFromReq } from "../utils/get-ip-from-req.js";
import { toUserPageUrl } from "../utils/user-page-url.js";
import { checkCallbackRateLimit } from "../middleware/rate-limiter-auth.js";
import database_default from "../database/index.js";
import { getSecret } from "../utils/get-secret.js";
import { AuthenticationService } from "../services/authentication.js";
import { hasLiveLoginSession, isUserActive, readLoginId, recordLoginReauthentication } from "./utils/reauthentication.js";
import { verifyJWT } from "../utils/jwt.js";
import { createDefaultAccountability } from "../permissions/utils/create-default-accountability.js";
import { respond } from "../middleware/respond.js";
import { getAuthProvider } from "../auth.js";
import { setAddressProofCookie } from "./utils/address-proof-cookie.js";
import { isLoginRedirectAllowed } from "../utils/is-login-redirect-allowed.js";
import { LINK_SESSION_REFUSAL, readBrowserSession, readProvenLinkSession } from "./utils/browser-session.js";
import { toFlowCookieName } from "./utils/sso-purpose.js";
import { useEnv } from "@directus/env";
import { ErrorCode, ForbiddenError, InvalidCredentialsError, InvalidPayloadError, UserSuspendedError, isDirectusError } from "@directus/errors";
import express, { Router } from "express";
import jwt from "jsonwebtoken";

//#region src/auth/sso-auth-router.ts
/**
* 92 A: what a provider answers a prompt none login it would show a screen to,
* the OpenID Connect `error` of its callback
*/
const PROMPT_NONE_REFUSALS = new Set([
	"login_required",
	"interaction_required",
	"consent_required",
	"account_selection_required"
]);
/** 92 1 A: the purposes whose provider is always asked a fresh login */
const FRESH_LOGIN_PURPOSES = new Set(["link", "reauthenticate"]);
/**
* 92 A: a start's `?prompt=`, `true` the INVALID_TOKEN retry's consent, `none`
* no screen, refused (1 A) where the purpose asks a fresh login; any other
* value is refused by name
*/
function readStartPrompt(queryPrompt, flowPurpose) {
	if (queryPrompt === void 0) return false;
	if (queryPrompt === "true") return true;
	if (queryPrompt === "none" && !FRESH_LOGIN_PURPOSES.has(flowPurpose)) return "none";
	throw new InvalidPayloadError({ reason: `Prompt ${JSON.stringify(queryPrompt)} isn't one a ${flowPurpose} can ask` });
}
/** 92 A: a start's `?login_hint=`, the address the provider logs in */
function readLoginHint(queryLoginHint) {
	if (queryLoginHint === void 0 || typeof queryLoginHint === "string") return queryLoginHint;
	throw new InvalidPayloadError({ reason: `Login hint ${JSON.stringify(queryLoginHint)} isn't one text` });
}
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
		const authProvider = getAuthProvider(providerName);
		const codeVerifier = authProvider.generateCodeVerifier();
		const signedToken = jwt.sign({
			purpose: flowPurpose,
			provider: providerName,
			verifier: codeVerifier,
			...flowCookiePayload
		}, getSecret(), {
			expiresIn: env[`AUTH_${providerName.toUpperCase()}_LOGIN_TIMEOUT`] ?? "5m",
			issuer: "directus"
		});
		res.cookie(cookieName, signedToken, {
			httpOnly: true,
			sameSite: "lax",
			secure: Boolean(env["SESSION_COOKIE_SECURE"])
		});
		try {
			return res.redirect(await authProvider.generateAuthUrl(codeVerifier, flowCookiePayload.prompt, flowPurpose, flowCookiePayload.loginHint));
		} catch {
			return res.redirect(toUserPageUrl("USER_LOGIN_URL").setQuery("reason", ErrorCode.ServiceUnavailable).toString());
		}
	};
	router.use((_req, res, next) => {
		res.locals["cache"] = false;
		next();
	});
	router.get("/", checkCallbackRateLimit, async_handler_default(async (req, res) => {
		const redirectTarget = req.query["redirect"];
		if (isLoginRedirectAllowed(redirectTarget, providerName) === false) throw new InvalidPayloadError({ reason: `URL ${JSON.stringify(redirectTarget)} can't be used to redirect after login` });
		const startPrompt = readStartPrompt(req.query["prompt"], flowPurpose);
		const loginHint = readLoginHint(req.query["login_hint"]);
		let accountUserId = null;
		let loginId;
		if (flowPurpose === "link") try {
			const linkSession = await readProvenLinkSession(req);
			accountUserId = linkSession.user;
			loginId = await readLoginId(database_default(), linkSession.token, linkSession.user);
		} catch (error) {
			if (typeof redirectTarget === "string" && redirectTarget !== "" && isDirectusError(error, ErrorCode.ReauthenticationRequired)) return res.redirect(`${redirectTarget.split("?")[0]}?reason=${error.code}`);
			throw error;
		}
		if (flowPurpose === "reauthenticate") {
			const browserSession = await readBrowserSession(req, "Confirming it is you requires a logged-in session");
			accountUserId = browserSession.user;
			loginId = await readLoginId(database_default(), browserSession.token, browserSession.user);
		}
		return await startFlow(res, {
			redirect: redirectTarget,
			prompt: startPrompt,
			accountUserId,
			...loginId !== void 0 && { loginId },
			...loginHint !== void 0 && { loginHint }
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
			if (tokenData.purpose !== flowPurpose || tokenData.provider !== providerName) throw new InvalidCredentialsError();
		} catch (e) {
			logger.warn(e, `[${protocolName}:${providerName}] Couldn't verify the flow cookie`);
			return res.redirect(toUserPageUrl("USER_LOGIN_URL").setQuery("reason", ErrorCode.InvalidCredentials).toString());
		}
		const { verifier, redirect, prompt, accountUserId, loginId, loginHint } = tokenData;
		if (prompt === "none" && req.query["code"] === void 0 && PROMPT_NONE_REFUSALS.has(req.query["error"])) {
			res.clearCookie(cookieName);
			const restartParams = [];
			if (redirect) restartParams.push(`redirect=${encodeURIComponent(redirect)}`);
			if (loginHint !== void 0) restartParams.push(`login_hint=${encodeURIComponent(loginHint)}`);
			if (restartParams.length === 0) return res.redirect("./");
			return res.redirect(`./?${restartParams.join("&")}`);
		}
		const defaultAccountability = createDefaultAccountability({ ip: getIPFromReq(req) });
		const userAgent = req.get("user-agent")?.substring(0, 1024);
		if (userAgent) defaultAccountability.userAgent = userAgent;
		const requestOrigin = req.get("origin");
		if (requestOrigin) defaultAccountability.origin = requestOrigin;
		const authenticationService = new AuthenticationService({
			accountability: defaultAccountability,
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
				if (!accountUserId || !loginId || !await hasLiveLoginSession(database_default(), loginId, accountUserId)) {
					if (accountUserId && !await isUserActive(database_default(), accountUserId)) throw new UserSuspendedError();
					throw new ForbiddenError({ reason: LINK_SESSION_REFUSAL });
				}
				const linkedIdentity = await getAuthProvider(providerName).getIdentity(callbackPayload, {
					purpose: "link",
					accountUserId: accountUserId ?? null,
					ip: defaultAccountability.ip
				});
				if (redirect) return res.redirect(redirect);
				res.locals["payload"] = { data: { id: linkedIdentity.id } };
				return next();
			}
			if (flowPurpose === "reauthenticate") {
				if (!accountUserId || !loginId) throw new InvalidCredentialsError();
				await getAuthProvider(providerName).getIdentity(callbackPayload, {
					purpose: "reauthenticate",
					accountUserId,
					ip: defaultAccountability.ip
				});
				await recordLoginReauthentication(database_default(), loginId, accountUserId);
				if (redirect) return res.redirect(redirect);
				return next();
			}
			authResponse = await authenticationService.login(providerName, callbackPayload, {
				session: authMode === "session",
				purpose: flowPurpose
			});
		} catch (error) {
			if (isDirectusError(error, ErrorCode.InvalidToken) && prompt !== true) {
				if (flowPurpose === "link" || flowPurpose === "reauthenticate") return await startFlow(res, {
					redirect,
					prompt: true,
					accountUserId: accountUserId ?? null,
					...loginId !== void 0 && { loginId }
				});
				const redirectQuery = redirect ? `redirect=${encodeURIComponent(redirect)}&` : "";
				return res.redirect(`./?${redirectQuery}prompt=true`);
			}
			if (redirect) {
				let errorReason = "UNKNOWN_EXCEPTION";
				let proofFragment = "";
				if (isDirectusError(error)) {
					errorReason = error.code;
					if (isDirectusError(error, ErrorCode.AddressOnOtherAccount) && error.extensions.proof !== void 0) {
						proofFragment = `#proof=${error.extensions.proof}`;
						setAddressProofCookie(res, error, authMode);
					}
				} else logger.warn(error, `[${protocolName}:${providerName}] Unexpected error during the login`);
				return res.redirect(`${redirect.split("?")[0]}?reason=${errorReason}${proofFragment}`);
			}
			logger.warn(error, `[${protocolName}:${providerName}] Unexpected error during the login`);
			setAddressProofCookie(res, error, authMode);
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