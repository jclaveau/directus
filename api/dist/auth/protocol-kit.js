import { isEmailUnverified } from "./utils/verified-email.js";
import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from "../constants.js";
import { getConfigFromEnv } from "../utils/get-config-from-env.js";
import { createRateLimiter } from "../rate-limiter.js";
import { getSecret } from "../utils/get-secret.js";
import { stall } from "../utils/stall.js";
import { verifyJWT } from "../utils/jwt.js";
import { createDefaultAccountability } from "../permissions/utils/create-default-accountability.js";
import { readPublicRegistrationOrRefuse } from "../services/users.js";
import async_handler_default from "../utils/async-handler.js";
import { getIPFromReq } from "../utils/get-ip-from-req.js";
import { spendRegistrationBudgetOrRedirect } from "../middleware/rate-limiter-registration.js";
import { respond } from "../middleware/respond.js";
import { AuthProtocol } from "./auth.js";
import { PasswordAuthProtocol } from "./protocols/password.js";
import { getAuthProvider } from "../auth.js";
import rate_limiter_auth_default, { checkCallbackRateLimit } from "../middleware/rate-limiter-auth.js";
import { isLoginRedirectAllowed } from "../utils/is-login-redirect-allowed.js";
import { readLinkSessionUser } from "./utils/link-user.js";
import { FLOW_PURPOSES, toCallbackUrl, toFlowCookieName } from "./utils/sso-purpose.js";
import { createSsoAuthRouter } from "./sso-auth-router.js";
import { resolveSsoIdentity, updateIdentityAuthData } from "./utils/sso-identity.js";
import { RateLimiterRes } from "rate-limiter-flexible";

//#region src/auth/protocol-kit.ts
/**
* Point 50 A: what core gives a protocol extension as `context.auth`, so the
* protocol imports nothing of core's.
*/
const authProtocolKit = {
	AuthProtocol,
	PasswordAuthProtocol,
	getAuthProvider,
	resolveSsoIdentity,
	updateIdentityAuthData,
	readLinkSessionUser,
	readPublicRegistrationOrRefuse,
	isEmailUnverified,
	FLOW_PURPOSES,
	toCallbackUrl,
	toFlowCookieName,
	createSsoAuthRouter,
	isLoginRedirectAllowed,
	respond,
	checkAuthRateLimit: rate_limiter_auth_default,
	checkCallbackRateLimit,
	spendRegistrationBudgetOrRedirect,
	asyncHandler: async_handler_default,
	getIPFromReq,
	REFRESH_COOKIE_OPTIONS,
	SESSION_COOKIE_OPTIONS,
	getSecret,
	verifyJWT,
	getConfigFromEnv,
	createDefaultAccountability,
	createRateLimiter,
	RateLimiterRes,
	stall
};

//#endregion
export { authProtocolKit };