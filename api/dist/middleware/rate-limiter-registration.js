import { createRateLimiter } from "../rate-limiter.js";
import async_handler_default from "../utils/async-handler.js";
import { redirectPastBudget, spendIpBudget } from "../utils/spend-ip-budget.js";
import { validateEnv } from "../utils/validate-env.js";
import { useEnv } from "@directus/env";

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
	await spendIpBudget(rateLimiter, env["RATE_LIMITER_REGISTRATION_POINTS"], req, res);
}
/**
* Ruling 68 A: the same spend where the browser lands (the sso register
* callback, the SAML ACS), which past the budget redirects to the login page,
* as a callback past the auth budget does (66 A). Resolves whether it did.
*/
async function spendRegistrationBudgetOrRedirect(req, res) {
	return redirectPastBudget(() => spendRegistrationBudget(req, res), res);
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