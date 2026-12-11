import { HitRateLimitError } from '@directus/errors';
import type { SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import { RateLimiterRes } from 'rate-limiter-flexible';
import { createRateLimiter } from '../../rate-limiter.js';
import { SettingsService } from '../../services/settings.js';

/**
 * Point 20 A: a verification mail spends the account's login attempts, in the
 * `RATE_LIMITER_DURATION` window; a login's budget, never suspending.
 */
const addressMailLimiter = createRateLimiter('RATE_LIMITER', {
	keyPrefix: 'identity-verification',
});

/**
 * @param budgetKey the account the mail is sent for, or the address itself
 * when nobody is logged in
 * @throws HitRateLimitError past `auth_login_attempts`
 */
export async function spendAddressMail(
	context: { knex: Knex; schema: SchemaOverview },
	budgetKey: string,
): Promise<void> {
	const { auth_login_attempts: allowedAttempts } = await new SettingsService({
		knex: context.knex,
		schema: context.schema,
	}).readSingleton({ fields: ['auth_login_attempts'] });

	// No attempts setting limits no login, so it limits no mail either
	if (allowedAttempts === null || allowedAttempts === undefined) {
		return;
	}

	addressMailLimiter.points = allowedAttempts;

	try {
		await addressMailLimiter.consume(budgetKey);
	}
	catch (error) {
		if (error instanceof RateLimiterRes) {
			throw new HitRateLimitError({
				limit: allowedAttempts,
				reset: new Date(Date.now() + error.msBeforeNext),
			});
		}

		throw error;
	}
}
