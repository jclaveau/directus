import { findAuthProtocol } from "../auth/protocol-registry.js";
import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from "../constants.js";
import { useLogger } from "../logger/index.js";
import async_handler_default from "../utils/async-handler.js";
import { getIPFromReq } from "../utils/get-ip-from-req.js";
import rate_limiter_auth_default from "../middleware/rate-limiter-auth.js";
import database_default from "../database/index.js";
import { SettingsService } from "../services/settings.js";
import { getSecret } from "../utils/get-secret.js";
import { AuthenticationService } from "../services/authentication.js";
import { addPublicRegistration, getAuthProviders } from "../utils/get-auth-providers.js";
import { readReauthenticationExpiry, recordReauthentication } from "../auth/utils/reauthentication.js";
import { verifyAccessJWT } from "../utils/jwt.js";
import { createDefaultAccountability } from "../permissions/utils/create-default-accountability.js";
import { UsersService } from "../services/users.js";
import isDirectusJWT from "../utils/is-directus-jwt.js";
import { respond } from "../middleware/respond.js";
import { useEnv } from "@directus/env";
import { ErrorCode, InvalidCredentialsError, InvalidPayloadError, isDirectusError } from "@directus/errors";
import { Router } from "express";

//#region src/controllers/auth.ts
const router = Router();
const env = useEnv();
const logger = useLogger();
/**
* Mounts each provider's login router, once the providers are registered: a
* provider whose protocol its AUTH_<P>_PRESET sets has none at module load.
*/
function mountLoginRouters() {
	for (const authProvider of getAuthProviders()) {
		const authRouter = findAuthProtocol(authProvider.protocol)?.createRouter(authProvider.name, "login");
		if (!authRouter) {
			logger.warn(`Couldn't create login router for auth provider "${authProvider.name}"`);
			continue;
		}
		router.use(`/login/${authProvider.name}`, authRouter);
	}
}
/**
* 160 A: mounts each SSO provider's reauthenticate router at
* `/auth/reauthenticate/<provider>`, its own callback beside; a protocol with
* no such flow (password, ldap: `POST /auth/reauthenticate`) gives none.
*/
function mountReauthenticateRouters() {
	for (const authProvider of getAuthProviders()) {
		const reauthenticateRouter = findAuthProtocol(authProvider.protocol)?.createRouter(authProvider.name, "reauthenticate");
		if (reauthenticateRouter !== void 0) router.use(`/reauthenticate/${authProvider.name}`, reauthenticateRouter);
	}
}
function getCurrentMode(req) {
	if (req.body.mode) return req.body.mode;
	if (req.body.refresh_token) return "json";
	return "cookie";
}
function getCurrentRefreshToken(req, mode) {
	if (mode === "json") return req.body.refresh_token;
	if (mode === "cookie") return req.cookies[env["REFRESH_TOKEN_COOKIE_NAME"]];
	if (mode === "session") {
		const token = req.cookies[env["SESSION_COOKIE_NAME"]];
		if (isDirectusJWT(token)) return verifyAccessJWT(token, getSecret()).session;
	}
}
router.post("/refresh", async_handler_default(async (req, res, next) => {
	const accountability = createDefaultAccountability({ ip: getIPFromReq(req) });
	const userAgent = req.get("user-agent")?.substring(0, 1024);
	if (userAgent) accountability.userAgent = userAgent;
	const origin = req.get("origin");
	if (origin) accountability.origin = origin;
	const authenticationService = new AuthenticationService({
		accountability,
		schema: req.schema
	});
	const mode = getCurrentMode(req);
	const currentRefreshToken = getCurrentRefreshToken(req, mode);
	if (!currentRefreshToken) throw new InvalidPayloadError({ reason: `The refresh token is required in either the payload or cookie` });
	const { accessToken, refreshToken, expires } = await authenticationService.refresh(currentRefreshToken, { session: mode === "session" });
	const payload = { expires };
	if (mode === "json") {
		payload.refresh_token = refreshToken;
		payload.access_token = accessToken;
	}
	if (mode === "cookie") {
		res.cookie(env["REFRESH_TOKEN_COOKIE_NAME"], refreshToken, REFRESH_COOKIE_OPTIONS);
		payload.access_token = accessToken;
	}
	if (mode === "session") res.cookie(env["SESSION_COOKIE_NAME"], accessToken, SESSION_COOKIE_OPTIONS);
	res.locals["payload"] = { data: payload };
	return next();
}), respond);
router.post("/logout", async_handler_default(async (req, res, next) => {
	const accountability = createDefaultAccountability({ ip: getIPFromReq(req) });
	const userAgent = req.get("user-agent")?.substring(0, 1024);
	if (userAgent) accountability.userAgent = userAgent;
	const origin = req.get("origin");
	if (origin) accountability.origin = origin;
	const authenticationService = new AuthenticationService({
		accountability,
		schema: req.schema
	});
	const currentRefreshToken = getCurrentRefreshToken(req, getCurrentMode(req));
	if (!currentRefreshToken) throw new InvalidPayloadError({ reason: `The refresh token is required in either the payload or cookie` });
	await authenticationService.logout(currentRefreshToken);
	if (req.cookies[env["REFRESH_TOKEN_COOKIE_NAME"]]) res.clearCookie(env["REFRESH_TOKEN_COOKIE_NAME"], REFRESH_COOKIE_OPTIONS);
	if (req.cookies[env["SESSION_COOKIE_NAME"]]) res.clearCookie(env["SESSION_COOKIE_NAME"], SESSION_COOKIE_OPTIONS);
	return next();
}), respond);
router.post("/password/request", async_handler_default(async (req, _res, next) => {
	if (typeof req.body.email !== "string") throw new InvalidPayloadError({ reason: `"email" field is required` });
	const accountability = createDefaultAccountability({ ip: getIPFromReq(req) });
	const userAgent = req.get("user-agent")?.substring(0, 1024);
	if (userAgent) accountability.userAgent = userAgent;
	const origin = req.get("origin");
	if (origin) accountability.origin = origin;
	const service = new UsersService({
		accountability,
		schema: req.schema
	});
	try {
		await service.requestPasswordReset(req.body.email, req.body.reset_url || null);
		return next();
	} catch (err) {
		if (isDirectusError(err, ErrorCode.InvalidPayload)) throw err;
		else {
			logger.warn(err, `[email] ${err}`);
			return next();
		}
	}
}), respond);
router.post("/password/reset", async_handler_default(async (req, _res, next) => {
	if (typeof req.body.token !== "string") throw new InvalidPayloadError({ reason: `"token" field is required` });
	if (typeof req.body.password !== "string") throw new InvalidPayloadError({ reason: `"password" field is required` });
	const accountability = createDefaultAccountability({ ip: getIPFromReq(req) });
	const userAgent = req.get("user-agent")?.substring(0, 1024);
	if (userAgent) accountability.userAgent = userAgent;
	const origin = req.get("origin");
	if (origin) accountability.origin = origin;
	await new UsersService({
		accountability,
		schema: req.schema
	}).resetPassword(req.body.token, req.body.password);
	return next();
}), respond);
/**
* 156 A: the session proves its user again by the account's password, an
* LDAP identity's included, and its OTP when it has TFA (453 A); an SSO
* identity proves it at `/auth/reauthenticate/<provider>`. Under the login
* budget, as a login.
*/
router.post("/reauthenticate", rate_limiter_auth_default, async_handler_default(async (req, _res, next) => {
	const accountUser = req.accountability?.user;
	if (!accountUser) throw new InvalidCredentialsError();
	if (typeof req.body?.password !== "string" || req.body.password === "") throw new InvalidPayloadError({ reason: "\"password\" is required" });
	const otpCode = typeof req.body.otp === "string" ? req.body.otp : void 0;
	await new AuthenticationService({
		accountability: req.accountability,
		schema: req.schema
	}).verifyPasswordAndOtp(accountUser, req.body.password, otpCode);
	await recordReauthentication(database_default(), req.accountability?.session, accountUser);
	return next();
}), respond);
/**
* 230 A: how long the calling session's proof still lasts, in ms left as the
* login's `expires`.
*
* `GET /auth/reauthenticate` 1 minute after a proof, TTL 5m
* → `{ "data": { "expires": 240000 } }`; no proof → `{ "expires": null }`
*/
router.get("/reauthenticate", async_handler_default(async (req, res, next) => {
	if (!req.accountability?.user) throw new InvalidCredentialsError();
	res.locals["payload"] = { data: { expires: await readReauthenticationExpiry(database_default(), req.accountability) } };
	return next();
}), respond);
router.get("/", async_handler_default(async (req, res, next) => {
	const sessionOnly = "sessionOnly" in req.query && (req.query["sessionOnly"] === "" || Boolean(req.query["sessionOnly"]));
	const { public_registration: publicRegistrationSetting } = await new SettingsService({ schema: req.schema }).readSingleton({ fields: ["public_registration"] });
	res.locals["payload"] = { data: addPublicRegistration(getAuthProviders({ sessionOnly }), publicRegistrationSetting) };
	return next();
}), respond);
var auth_default = router;

//#endregion
export { auth_default as default, mountLoginRouters, mountReauthenticateRouters };