import { ErrorCode, HitRateLimitError } from '@directus/errors';
import type { Request, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import type { RateLimiterAbstract } from 'rate-limiter-flexible';
import { getIPFromReq } from './get-ip-from-req.js';
import { toUserPageUrl } from './user-page-url.js';

/**
 * Spends 1 point of the request IP's budget; `res` takes the Retry-After
 * header when given
 *
 * @throws HitRateLimitError past the budget
 */
export async function spendIpBudget(
	rateLimiter: RateLimiterAbstract,
	budgetPoints: number,
	req: Request | IncomingMessage,
	res?: Response,
): Promise<void> {
	const requestIp = getIPFromReq(req);

	if (!requestIp) {
		return;
	}

	try {
		await rateLimiter.consume(requestIp, 1);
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
			limit: budgetPoints,
			reset: new Date(Date.now() + rateLimiterRes.msBeforeNext),
		});
	}
}

/**
 * The spend where the browser lands, which past the budget redirects to the
 * login page. Resolves whether it did.
 */
export async function redirectPastBudget(
	spendBudget: () => Promise<void>,
	res: Response,
): Promise<boolean> {
	try {
		await spendBudget();
	}
	catch (spendError) {
		if (spendError instanceof HitRateLimitError) { // bb-unit-only: a Redis outage limits nothing, it raises no error
			res.redirect(
				toUserPageUrl('USER_LOGIN_URL')
					.setQuery('reason', ErrorCode.RequestsExceeded)
					.toString(),
			);

			return true;
		}

		throw spendError; // bb-unit-only: a Redis outage limits nothing, it raises no error
	}

	return false;
}
