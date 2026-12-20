import { useEnv } from '@directus/env';
import { ErrorCode, HitRateLimitError } from '@directus/errors';
import type { Request, RequestHandler, Response } from 'express';
import type { RateLimiterMemory, RateLimiterRedis } from 'rate-limiter-flexible';
import { createRateLimiter } from '../rate-limiter.js';
import asyncHandler from '../utils/async-handler.js';
import { getIPFromReq } from '../utils/get-ip-from-req.js';
import { toUserPageUrl } from '../utils/user-page-url.js';
import { validateEnv } from '../utils/validate-env.js';

export let rateLimiter: RateLimiterRedis | RateLimiterMemory;

const env = useEnv();

if (env['RATE_LIMITER_REGISTRATION_ENABLED'] === true) {
	validateEnv(['RATE_LIMITER_REGISTRATION_DURATION', 'RATE_LIMITER_REGISTRATION_POINTS']);

	rateLimiter = createRateLimiter('RATE_LIMITER_REGISTRATION');
}

/**
 * Spends 1 point of the request IP's registration budget, or refuses past
 * it. Point 64 A: a SAML register spends it from the login's ACS.
 */
export async function spendRegistrationBudget(
	req: Request,
	res?: Response,
): Promise<void> {
	if (env['RATE_LIMITER_REGISTRATION_ENABLED'] !== true) {
		return;
	}

	const requestIp = getIPFromReq(req);

	if (!requestIp) {
		return;
	}

	try {
		await rateLimiter.consume(requestIp, 1);
	}
	catch (rateLimiterRes: any) {
		// A Redis outage no longer arrives here: the limiter falls back to one
		// that refuses nothing rather than rejecting. See `rate-limiter.ts`.
		if (rateLimiterRes instanceof Error) { // bb-unit-only: a Redis outage limits nothing, it raises no error
			throw rateLimiterRes;
		}

		res?.set(
			'Retry-After',
			String(Math.round(rateLimiterRes.msBeforeNext / 1000)),
		);

		throw new HitRateLimitError({
			limit: env['RATE_LIMITER_REGISTRATION_POINTS'],
			reset: new Date(Date.now() + rateLimiterRes.msBeforeNext),
		});
	}
}

/**
 * Ruling 68 A: the same spend where the browser lands (the sso register
 * callback, the SAML ACS), which past the budget redirects to the login page,
 * as a callback past the auth budget does (66 A). Resolves whether it did.
 */
export async function spendRegistrationBudgetOrRedirect(
	req: Request,
	res: Response,
): Promise<boolean> {
	try {
		await spendRegistrationBudget(req, res);
	}
	catch (spendError) {
		if (spendError instanceof HitRateLimitError) { // bb-unit-only: a Redis outage limits nothing, it raises no error
			res.redirect(
				toUserPageUrl('USER_LOGIN_URL', ['admin', 'login'])
					.setQuery('reason', ErrorCode.RequestsExceeded)
					.toString(),
			);

			return true;
		}

		throw spendError; // bb-unit-only: a Redis outage limits nothing, it raises no error
	}

	return false;
}

export const checkRegistrationCallbackLimit: RequestHandler = asyncHandler(
	async (req, res, next) => {
		if (await spendRegistrationBudgetOrRedirect(req, res)) {
			return;
		}

		next();
	},
);

const checkRateLimit: RequestHandler = asyncHandler(async (req, res, next) => {
	await spendRegistrationBudget(req, res);
	next();
});

export default checkRateLimit;
