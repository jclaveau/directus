import { createRateLimiter } from "../rate-limiter.js";
import async_handler_default from "../utils/async-handler.js";
import { redirectPastBudget, spendIpBudget } from "../utils/spend-ip-budget.js";
import { validateCountEnv } from "../utils/validate-env.js";
import { useEnv } from "@directus/env";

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
	spendAuthBudget = (req, res) => {
		return spendIpBudget(authRateLimiter, env["RATE_LIMITER_AUTH_POINTS"], req, res);
	};
	checkAuthRateLimit = async_handler_default(async (req, res, next) => {
		await /* @__PURE__ */ spendAuthBudget(req, res);
		next();
	});
	checkCallbackRateLimit = async_handler_default(async (req, res, next) => {
		if (await redirectPastBudget(() => /* @__PURE__ */ spendAuthBudget(req, res), res)) return;
		next();
	});
}
var rate_limiter_auth_default = checkAuthRateLimit;

//#endregion
export { checkCallbackRateLimit, rate_limiter_auth_default as default, spendAuthBudget };