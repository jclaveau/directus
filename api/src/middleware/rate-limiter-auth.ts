import { useEnv } from '@directus/env';
import { ErrorCode, HitRateLimitError } from '@directus/errors';
import type { Request, RequestHandler, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import { createRateLimiter } from '../rate-limiter.js';
import asyncHandler from '../utils/async-handler.js';
import { getIPFromReq } from '../utils/get-ip-from-req.js';
import { toUserPageUrl } from '../utils/user-page-url.js';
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

	spendAuthBudget = async (req: Request | IncomingMessage, res?: Response) => {
		const requestIp = getIPFromReq(req);

		if (requestIp) {
			try {
				await authRateLimiter.consume(requestIp, 1);
			}
			catch (rateLimiterRes: any) {
				// A Redis outage does not arrive here: see `rate-limiter.ts`.
				if (rateLimiterRes instanceof Error) { // bb-unit-only: a Redis outage limits nothing, it raises no error
					throw rateLimiterRes;
				}

				res?.set(
					'Retry-After',
					String(Math.round(rateLimiterRes.msBeforeNext / 1000)),
				);

				throw new HitRateLimitError({
					limit: env['RATE_LIMITER_AUTH_POINTS'] as number,
					reset: new Date(Date.now() + rateLimiterRes.msBeforeNext),
				});
			}
		}
	};

	checkAuthRateLimit = asyncHandler(async (req, res, next) => {
		await spendAuthBudget(req, res);
		next();
	});

	checkCallbackRateLimit = asyncHandler(async (req, res, next) => {
		try {
			await spendAuthBudget(req, res);
		}
		catch (spendError) {
			if (spendError instanceof HitRateLimitError) { // bb-unit-only: a Redis outage limits nothing, it raises no error
				return res.redirect(
					toUserPageUrl('USER_LOGIN_URL', ['admin', 'login'])
						.setQuery('reason', ErrorCode.RequestsExceeded)
						.toString(),
				);
			}

			throw spendError; // bb-unit-only: a Redis outage limits nothing, it raises no error
		}

		next();
	});
}

export default checkAuthRateLimit;
