import { useEnv } from '@directus/env';
import { HitRateLimitError } from '@directus/errors';
import type { RequestHandler } from 'express';
import { createRateLimiter } from '../rate-limiter.js';
import asyncHandler from '../utils/async-handler.js';
import { getIPFromReq } from '../utils/get-ip-from-req.js';
import { validateCountEnv } from '../utils/validate-env.js';

let checkAuthRateLimit: RequestHandler = (_req, _res, next) => next();

const env = useEnv();

// One budget per IP over every sso start and callback, whatever its provider
// or purpose (#782, CodeQL #102/#103).
if (env['RATE_LIMITER_AUTH_ENABLED'] === true) {
	validateCountEnv(['RATE_LIMITER_AUTH_POINTS', 'RATE_LIMITER_AUTH_DURATION']);

	const authRateLimiter = createRateLimiter('RATE_LIMITER_AUTH');

	checkAuthRateLimit = asyncHandler(async (req, res, next) => {
		const requestIp = getIPFromReq(req);

		if (requestIp) {
			try {
				await authRateLimiter.consume(requestIp, 1);
			}
			catch (rateLimiterRes: any) {
				// A Redis outage does not arrive here: see `rate-limiter.ts`.
				if (rateLimiterRes instanceof Error) {
					throw rateLimiterRes;
				}

				res.set(
					'Retry-After',
					String(Math.round(rateLimiterRes.msBeforeNext / 1000)),
				);

				throw new HitRateLimitError({
					limit: env['RATE_LIMITER_AUTH_POINTS'] as number,
					reset: new Date(Date.now() + rateLimiterRes.msBeforeNext),
				});
			}
		}

		next();
	});
}

export default checkAuthRateLimit;
