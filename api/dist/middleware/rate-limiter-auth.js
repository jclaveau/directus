import { createRateLimiter } from "../rate-limiter.js";
import async_handler_default from "../utils/async-handler.js";
import { getIPFromReq } from "../utils/get-ip-from-req.js";
import { toUserPageUrl } from "../utils/user-page-url.js";
import { validateCountEnv } from "../utils/validate-env.js";
import { useEnv } from "@directus/env";
import { ErrorCode, HitRateLimitError } from "@directus/errors";

//#region src/middleware/rate-limiter-auth.ts
let checkAuthRateLimit = (_req, _res, next) => next();
/**
* The same budget on a route the browser lands on, so past it the browser
* gets the login page, as for the route's other failures: the sso callbacks
* (ruling 66 A) and the sso starts (ruling 70 A)
*/
let checkCallbackRateLimit = checkAuthRateLimit;
/**
* 7 A: the login budget a route spends where no middleware runs, a GraphQL
* resolver's or a socket login's upgrade request's (#808 1 A); `res` takes
* the Retry-After header when given
*
* @throws HitRateLimitError past the budget
*/
let spendAuthBudget = async (_req, _res) => {};
const env = useEnv();
if (env["RATE_LIMITER_AUTH_ENABLED"] === true) {
	validateCountEnv(["RATE_LIMITER_AUTH_POINTS", "RATE_LIMITER_AUTH_DURATION"]);
	const authRateLimiter = createRateLimiter("RATE_LIMITER_AUTH");
	spendAuthBudget = async (req, res) => {
		const requestIp = getIPFromReq(req);
		if (requestIp) try {
			await authRateLimiter.consume(requestIp, 1);
		} catch (rateLimiterRes) {
			if (rateLimiterRes instanceof Error) throw rateLimiterRes;
			res?.set("Retry-After", String(Math.round(rateLimiterRes.msBeforeNext / 1e3)));
			throw new HitRateLimitError({
				limit: env["RATE_LIMITER_AUTH_POINTS"],
				reset: new Date(Date.now() + rateLimiterRes.msBeforeNext)
			});
		}
	};
	checkAuthRateLimit = async_handler_default(async (req, res, next) => {
		await /* @__PURE__ */ spendAuthBudget(req, res);
		next();
	});
	checkCallbackRateLimit = async_handler_default(async (req, res, next) => {
		try {
			await /* @__PURE__ */ spendAuthBudget(req, res);
		} catch (spendError) {
			if (spendError instanceof HitRateLimitError) return res.redirect(toUserPageUrl("USER_LOGIN_URL", ["admin", "login"]).setQuery("reason", ErrorCode.RequestsExceeded).toString());
			throw spendError;
		}
		next();
	});
}
var rate_limiter_auth_default = checkAuthRateLimit;

//#endregion
export { checkCallbackRateLimit, rate_limiter_auth_default as default, spendAuthBudget };