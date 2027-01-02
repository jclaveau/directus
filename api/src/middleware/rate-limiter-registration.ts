import { useEnv } from '@directus/env';
import type { Request, RequestHandler, Response } from 'express';
import type { RateLimiterMemory, RateLimiterRedis } from 'rate-limiter-flexible';
import { createRateLimiter } from '../rate-limiter.js';
import asyncHandler from '../utils/async-handler.js';
import { redirectPastBudget, spendIpBudget } from '../utils/spend-ip-budget.js';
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

	await spendIpBudget(
		rateLimiter,
		env['RATE_LIMITER_REGISTRATION_POINTS'] as number,
		req,
		res,
	);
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
	return redirectPastBudget(() => spendRegistrationBudget(req, res), res);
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
