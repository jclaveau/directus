import { useEnv } from '@directus/env';
import { HitRateLimitError } from '@directus/errors';
import type { SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import {
	type RateLimiterAbstract,
	RateLimiterRes,
} from 'rate-limiter-flexible';
import { createRateLimiter } from '../../rate-limiter.js';
import { SettingsService } from '../../services/settings.js';
import { getMilliseconds } from '../../utils/get-milliseconds.js';

/** Each kind has a count of its own, the login's apart from them all */
type AttemptKind = 'address-mail' | 'password-check' | 'password-reset';

const limiterByAttemptKind = new Map<AttemptKind, RateLimiterAbstract>();

/**
 * Spends one of the `auth_login_attempts` an account gets of a kind within
 * `ACCOUNT_ATTEMPTS_WINDOW`. Unlike a login's, a spent count never suspends.
 *
 * @param countedKey the account, or an address when nobody is logged in
 * @throws HitRateLimitError past `auth_login_attempts`
 */
export async function spendAccountAttempt(
	context: { knex: Knex; schema: SchemaOverview },
	attemptKind: AttemptKind,
	countedKey: string,
): Promise<void> {
	const { auth_login_attempts: allowedAttempts } = await new SettingsService({
		knex: context.knex,
		schema: context.schema,
	}).readSingleton({ fields: ['auth_login_attempts'] });

	// No attempts setting limits no login, so it limits nothing here either
	if (allowedAttempts === null || allowedAttempts === undefined) {
		return;
	}

	const attemptLimiter = readAttemptLimiter(attemptKind);
	attemptLimiter.points = allowedAttempts;

	try {
		await attemptLimiter.consume(countedKey);
	}
	catch (error) {
		if (error instanceof RateLimiterRes) { // bb-unit-only: a Redis outage counts nothing, it raises no error
			throw new HitRateLimitError({
				limit: allowedAttempts,
				reset: new Date(Date.now() + error.msBeforeNext),
			});
		}

		throw error; // bb-unit-only: a Redis outage counts nothing, it raises no error
	}
}

export async function resetAccountAttempts(
	attemptKind: AttemptKind,
	countedKey: string,
): Promise<void> {
	// Not `delete`: on a redis store away it waits for the connection
	await readAttemptLimiter(attemptKind)
		.set(countedKey, 0, readAttemptsWindowSeconds());
}

function readAttemptLimiter(attemptKind: AttemptKind): RateLimiterAbstract {
	const knownLimiter = limiterByAttemptKind.get(attemptKind);

	if (knownLimiter) {
		return knownLimiter;
	}

	const attemptLimiter = createRateLimiter('RATE_LIMITER', {
		keyPrefix: attemptKind,
		duration: readAttemptsWindowSeconds(),
		// The ip limiter's own settings, which would replace the window
		blockDuration: 0,
		execEvenly: false,
		inMemoryBlockOnConsumed: 0,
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
function readAttemptsWindowSeconds(): number {
	const windowValue = useEnv()['ACCOUNT_ATTEMPTS_WINDOW'];
	const windowMs = getMilliseconds(windowValue);

	if (windowMs === undefined) { // bb-unit-only: the boot refuses it first
		throw new Error(
			`ACCOUNT_ATTEMPTS_WINDOW ${JSON.stringify(windowValue)} is not a duration`,
		);
	}

	return Math.ceil(windowMs / 1000);
}
