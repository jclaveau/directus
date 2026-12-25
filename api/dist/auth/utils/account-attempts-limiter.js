import { getMilliseconds } from "../../utils/get-milliseconds.js";
import { createRateLimiter } from "../../rate-limiter.js";
import { SettingsService } from "../../services/settings.js";
import { useEnv } from "@directus/env";
import { HitRateLimitError } from "@directus/errors";
import { RateLimiterRes } from "rate-limiter-flexible";

//#region src/auth/utils/account-attempts-limiter.ts
const limiterByAttemptKind = /* @__PURE__ */ new Map();
/**
* Spends one of the `auth_login_attempts` an account gets of a kind within
* `ACCOUNT_ATTEMPTS_WINDOW`. Unlike a login's, a spent count never suspends.
*
* @param countedKey the account, or an address when nobody is logged in
* @throws HitRateLimitError past `auth_login_attempts`
*/
async function spendAccountAttempt(context, attemptKind, countedKey) {
	const { auth_login_attempts: allowedAttempts } = await new SettingsService({
		knex: context.knex,
		schema: context.schema
	}).readSingleton({ fields: ["auth_login_attempts"] });
	if (allowedAttempts === null || allowedAttempts === void 0) return;
	const attemptLimiter = readAttemptLimiter(attemptKind);
	attemptLimiter.points = allowedAttempts;
	try {
		await attemptLimiter.consume(countedKey);
	} catch (error) {
		if (error instanceof RateLimiterRes) throw new HitRateLimitError({
			limit: allowedAttempts,
			reset: new Date(Date.now() + error.msBeforeNext)
		});
		throw error;
	}
}
async function resetAccountAttempts(attemptKind, countedKey) {
	await readAttemptLimiter(attemptKind).set(countedKey, 0, readAttemptsWindowSeconds());
}
function readAttemptLimiter(attemptKind) {
	const knownLimiter = limiterByAttemptKind.get(attemptKind);
	if (knownLimiter) return knownLimiter;
	const attemptLimiter = createRateLimiter("RATE_LIMITER", {
		keyPrefix: attemptKind,
		duration: readAttemptsWindowSeconds(),
		blockDuration: 0,
		execEvenly: false,
		inMemoryBlockOnConsumed: 0
	});
	limiterByAttemptKind.set(attemptKind, attemptLimiter);
	return attemptLimiter;
}
/**
* ACCOUNT_ATTEMPTS_WINDOW in the seconds a limiter counts in; the boot already
* refused a malformed one
*
* @throws Error naming the value when it does not parse
*/
function readAttemptsWindowSeconds() {
	const windowValue = useEnv()["ACCOUNT_ATTEMPTS_WINDOW"];
	const windowMs = getMilliseconds(windowValue);
	if (windowMs === void 0) throw new Error(`ACCOUNT_ATTEMPTS_WINDOW ${JSON.stringify(windowValue)} is not a duration`);
	return Math.ceil(windowMs / 1e3);
}

//#endregion
export { resetAccountAttempts, spendAccountAttempt };