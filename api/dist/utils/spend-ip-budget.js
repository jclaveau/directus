import { getIPFromReq } from "./get-ip-from-req.js";
import { toUserPageUrl } from "./user-page-url.js";
import { ErrorCode, HitRateLimitError } from "@directus/errors";

//#region src/utils/spend-ip-budget.ts
/**
* Spends 1 point of the request IP's budget; `res` takes the Retry-After
* header when given
*
* @throws HitRateLimitError past the budget
*/
async function spendIpBudget(rateLimiter, budgetPoints, req, res) {
	const requestIp = getIPFromReq(req);
	if (!requestIp) return;
	try {
		await rateLimiter.consume(requestIp, 1);
	} catch (rateLimiterRes) {
		if (rateLimiterRes instanceof Error) throw rateLimiterRes;
		res?.set("Retry-After", String(Math.round(rateLimiterRes.msBeforeNext / 1e3)));
		throw new HitRateLimitError({
			limit: budgetPoints,
			reset: new Date(Date.now() + rateLimiterRes.msBeforeNext)
		});
	}
}
/**
* The spend where the browser lands, which past the budget redirects to the
* login page. Resolves whether it did.
*/
async function redirectPastBudget(spendBudget, res) {
	try {
		await spendBudget();
	} catch (spendError) {
		if (spendError instanceof HitRateLimitError) {
			res.redirect(toUserPageUrl("USER_LOGIN_URL").setQuery("reason", ErrorCode.RequestsExceeded).toString());
			return true;
		}
		throw spendError;
	}
	return false;
}

//#endregion
export { redirectPastBudget, spendIpBudget };