import { useEnv } from '@directus/env';
import type { Request, RequestHandler, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import { createRateLimiter } from '../rate-limiter.js';
import asyncHandler from '../utils/async-handler.js';
import { redirectPastBudget, spendIpBudget } from '../utils/spend-ip-budget.js';
import { validateCountEnv } from '../utils/validate-env.js';

let checkAuthRateLimit: RequestHandler = (_req, _res, next) => next();

/**
 * The same budget on a route the browser lands on, so past it the browser
 * gets the login page, as for the route's other failures: the sso callbacks
 * (ruling 66 A) and the sso starts (ruling 70 A)
 */
export let checkCallbackRateLimit: RequestHandler = checkAuthRateLimit;

/**
 * 7 A: the login budget a route spends where no middleware runs, a GraphQL
 * resolver's or a socket login's upgrade request's (#808 1 A); `res` takes
 * the Retry-After header when given
 *
 * @throws HitRateLimitError past the budget
 */
export let spendAuthBudget = async (
	_req: Request | IncomingMessage,
	_res?: Response,
): Promise<void> => {};

const env = useEnv();

// One budget per IP over every sso start and callback and every password or
// LDAP login, whatever its provider or purpose (#782, #807, CodeQL #102/#103).
if (env['RATE_LIMITER_AUTH_ENABLED'] === true) {
	validateCountEnv(['RATE_LIMITER_AUTH_POINTS', 'RATE_LIMITER_AUTH_DURATION']);

	const authRateLimiter = createRateLimiter('RATE_LIMITER_AUTH');

	spendAuthBudget = (req: Request | IncomingMessage, res?: Response) => {
		return spendIpBudget(
			authRateLimiter,
			env['RATE_LIMITER_AUTH_POINTS'] as number,
			req,
			res,
		);
	};

	checkAuthRateLimit = asyncHandler(async (req, res, next) => {
		await spendAuthBudget(req, res);
		next();
	});

	checkCallbackRateLimit = asyncHandler(async (req, res, next) => {
		if (await redirectPastBudget(() => spendAuthBudget(req, res), res)) {
			return;
		}

		next();
	});
}

export default checkAuthRateLimit;
