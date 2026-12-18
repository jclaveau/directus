import { createRateLimiter } from "../rate-limiter.js";
import async_handler_default from "../utils/async-handler.js";
import { getIPFromReq } from "../utils/get-ip-from-req.js";
import { toUserPageUrl } from "../utils/user-page-url.js";
import { validateEnv } from "../utils/validate-env.js";
import { useEnv } from "@directus/env";
import { ErrorCode, HitRateLimitError } from "@directus/errors";

//#region src/middleware/rate-limiter-registration.ts
let rateLimiter;
const env = useEnv();
if (env["RATE_LIMITER_REGISTRATION_ENABLED"] === true) {
	validateEnv(["RATE_LIMITER_REGISTRATION_DURATION", "RATE_LIMITER_REGISTRATION_POINTS"]);
	rateLimiter = createRateLimiter("RATE_LIMITER_REGISTRATION");
}
/**
* Spends 1 point of the request IP's registration budget, or refuses past
* it. Point 64 A: a SAML register spends it from the login's ACS.
*/
async function spendRegistrationBudget(req, res) {
	if (env["RATE_LIMITER_REGISTRATION_ENABLED"] !== true) return;
	const requestIp = getIPFromReq(req);
	if (!requestIp) return;
	try {
		await rateLimiter.consume(requestIp, 1);
	} catch (rateLimiterRes) {
		if (rateLimiterRes instanceof Error) throw rateLimiterRes;
		res.set("Retry-After", String(Math.round(rateLimiterRes.msBeforeNext / 1e3)));
		throw new HitRateLimitError({
			limit: env["RATE_LIMITER_REGISTRATION_POINTS"],
			reset: new Date(Date.now() + rateLimiterRes.msBeforeNext)
		});
	}
}
/**
* Ruling 68 A: the same spend where the browser lands (the sso register
* callback, the SAML ACS), which past the budget redirects to the login page,
* as a callback past the auth budget does (66 A). Resolves whether it did.
*/
async function spendRegistrationBudgetOrRedirect(req, res) {
	try {
		await spendRegistrationBudget(req, res);
	} catch (spendError) {
		if (spendError instanceof HitRateLimitError) {
			res.redirect(toUserPageUrl("USER_LOGIN_URL", ["admin", "login"]).setQuery("reason", ErrorCode.RequestsExceeded).toString());
			return true;
		}
		throw spendError;
	}
	return false;
}
const checkRegistrationCallbackLimit = async_handler_default(async (req, res, next) => {
	if (await spendRegistrationBudgetOrRedirect(req, res)) return;
	next();
});
const checkRateLimit = async_handler_default(async (req, res, next) => {
	await spendRegistrationBudget(req, res);
	next();
});
var rate_limiter_registration_default = checkRateLimit;

//#endregion
export { checkRegistrationCallbackLimit, rate_limiter_registration_default as default, rateLimiter, spendRegistrationBudget, spendRegistrationBudgetOrRedirect };