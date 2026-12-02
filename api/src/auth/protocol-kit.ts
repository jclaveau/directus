import type { AuthProtocolKit } from '@directus/extensions/scalabus';
import { RateLimiterRes } from 'rate-limiter-flexible';
import { getAuthProvider } from '../auth.js';
import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from '../constants.js';
import checkAuthRateLimit, {
	checkCallbackRateLimit,
} from '../middleware/rate-limiter-auth.js';
import {
	spendRegistrationBudgetOrRedirect,
} from '../middleware/rate-limiter-registration.js';
import { respond } from '../middleware/respond.js';
import {
	createDefaultAccountability,
} from '../permissions/utils/create-default-accountability.js';
import { createRateLimiter } from '../rate-limiter.js';
import { readPublicRegistrationOrRefuse } from '../services/users.js';
import asyncHandler from '../utils/async-handler.js';
import { getConfigFromEnv } from '../utils/get-config-from-env.js';
import { getIPFromReq } from '../utils/get-ip-from-req.js';
import { getSecret } from '../utils/get-secret.js';
import { isLoginRedirectAllowed } from '../utils/is-login-redirect-allowed.js';
import { verifyJWT } from '../utils/jwt.js';
import { stall } from '../utils/stall.js';
import { AuthProtocol } from './auth.js';
import { PasswordAuthProtocol } from './protocols/password.js';
import { createSsoAuthRouter } from './sso-auth-router.js';
import { readLinkSessionUser } from './utils/link-user.js';
import {
	resolveSsoIdentity,
	updateIdentityAuthData,
} from './utils/sso-identity.js';
import {
	FLOW_PURPOSES,
	toCallbackUrl,
	toFlowCookieName,
} from './utils/sso-purpose.js';
import { isEmailUnverified } from './utils/verified-email.js';

/**
 * Point 50 A: what core gives a protocol extension as `context.auth`, so the
 * protocol imports nothing of core's.
 */
export const authProtocolKit: AuthProtocolKit = {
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
	checkAuthRateLimit,
	checkCallbackRateLimit,
	spendRegistrationBudgetOrRedirect,
	asyncHandler,
	getIPFromReq,
	REFRESH_COOKIE_OPTIONS,
	SESSION_COOKIE_OPTIONS,
	getSecret,
	verifyJWT,
	getConfigFromEnv,
	createDefaultAccountability,
	createRateLimiter,
	RateLimiterRes,
	stall,
};
