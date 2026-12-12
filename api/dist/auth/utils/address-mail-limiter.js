import { createRateLimiter } from "../../rate-limiter.js";
import { SettingsService } from "../../services/settings.js";
import { HitRateLimitError } from "@directus/errors";
import { RateLimiterRes } from "rate-limiter-flexible";

//#region src/auth/utils/address-mail-limiter.ts
/**
* Point 20 A: a verification mail spends the account's login attempts, in the
* `RATE_LIMITER_DURATION` window; a login's budget, never suspending.
*/
const addressMailLimiter = createRateLimiter("RATE_LIMITER", { keyPrefix: "identity-verification" });
/**
* @param budgetKey the account the mail is sent for, or the address itself
* when nobody is logged in
* @throws HitRateLimitError past `auth_login_attempts`
*/
async function spendAddressMail(context, budgetKey) {
	const { auth_login_attempts: allowedAttempts } = await new SettingsService({
		knex: context.knex,
		schema: context.schema
	}).readSingleton({ fields: ["auth_login_attempts"] });
	if (allowedAttempts === null || allowedAttempts === void 0) return;
	addressMailLimiter.points = allowedAttempts;
	try {
		await addressMailLimiter.consume(budgetKey);
	} catch (error) {
		if (error instanceof RateLimiterRes) throw new HitRateLimitError({
			limit: allowedAttempts,
			reset: new Date(Date.now() + error.msBeforeNext)
		});
		throw error;
	}
}

//#endregion
export { spendAddressMail };