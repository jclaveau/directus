import { createHash } from 'node:crypto';
import { useEnv } from '@directus/env';
import { ReauthenticationRequiredError } from '@directus/errors';
import type { Accountability } from '@directus/types';
import type { Knex } from 'knex';
import { getMilliseconds } from '../../utils/get-milliseconds.js';

/**
 * 156 A: an own account's sensitive write (157 A) needs the session it comes
 * from to have proved its user within `REAUTHENTICATION_TTL`. A static token
 * has no session, so it never passes (158 A). A write to another account, or
 * one with no accountability, is not checked.
 *
 * `refuseStaleReauthentication(knex, accountability, ['<ada>'])` with ada's
 * session reauthenticated 7 minutes ago, TTL 5m → ReauthenticationRequiredError
 *
 * @throws ReauthenticationRequiredError
 */
export async function refuseStaleReauthentication(
	knex: Knex,
	accountability: Accountability | null,
	writtenUserIds: readonly (string | number)[],
): Promise<void> {
	const accountUser = accountability?.user;

	// A uuid key matches its row whatever its case, as Postgres reads it
	const writesOwnAccount = writtenUserIds.some((writtenUserId) => {
		return String(writtenUserId).toLowerCase() === accountUser?.toLowerCase();
	});

	if (!accountUser || !writesOwnAccount) {
		return;
	}

	if (!accountability.session) {
		throw new ReauthenticationRequiredError();
	}

	const provenSession = await knex
		.select('token')
		.from('directus_sessions')
		.where('token', accountability.session)
		.andWhere('user', accountUser)
		.andWhere('expires', '>=', new Date())
		.andWhere(
			'last_reauthentication',
			'>=',
			new Date(Date.now() - readReauthenticationTtl()),
		)
		.first();

	if (provenSession === undefined) {
		throw new ReauthenticationRequiredError();
	}
}

/**
 * 230 A: how long the session `accountability` comes from still holds its
 * proof, in ms left so the browser's clock does not matter; `null` with no
 * session, no proof, or a proof older than `REAUTHENTICATION_TTL`.
 *
 * `readReauthenticationExpiry(knex, { user: 'ada', session: 'ada-session' })`
 * with ada's session reauthenticated 1 minute ago, TTL 5m → `240000`
 */
export async function readReauthenticationExpiry(
	knex: Knex,
	accountability: Accountability | null,
): Promise<number | null> {
	const accountUser = accountability?.user;

	if (!accountUser || !accountability.session) {
		return null;
	}

	const reauthenticationTtl = readReauthenticationTtl();

	const provenSession = await knex
		.select('last_reauthentication')
		.from('directus_sessions')
		.where('token', accountability.session)
		.andWhere('user', accountUser)
		.andWhere('expires', '>=', new Date())
		.andWhere(
			'last_reauthentication',
			'>=',
			new Date(Date.now() - reauthenticationTtl),
		)
		.first();

	if (provenSession === undefined) {
		return null;
	}

	const provenAt = new Date(provenSession.last_reauthentication).getTime();

	return provenAt + reauthenticationTtl - Date.now();
}

/**
 * The users rows are written to: a key, or `{ id }` as GraphQL nests it.
 *
 * `[{ user: 'ada' }, { user: { id: 'bob' } }, {}]` → `['ada', 'bob']`
 */
export function readWrittenUserIds(
	writtenRows: readonly { user?: unknown }[],
): string[] {
	return writtenRows.flatMap(({ user }) => {
		const writtenUser = readWrittenUserId(user);

		return writtenUser === undefined
			? []
			: [writtenUser];
	});
}

/**
 * The user a row is written to: a key, or `{ id }` as GraphQL nests it.
 *
 * `'ada'` → `'ada'`, `{ id: 'bob' }` → `'bob'`, `null` → `undefined`
 */
export function readWrittenUserId(user: unknown): string | undefined {
	const writtenUser = typeof user === 'object' && user !== null
		? (user as { id?: unknown }).id
		: user;

	return typeof writtenUser === 'string'
		? writtenUser
		: undefined;
}

/**
 * REAUTHENTICATION_TTL in milliseconds; the boot already refused a malformed one
 *
 * @throws Error naming the value when it does not parse
 */
export function readReauthenticationTtl(): number {
	const ttlValue = useEnv()['REAUTHENTICATION_TTL'];
	const reauthenticationTtl = getMilliseconds(ttlValue);

	if (reauthenticationTtl === undefined) {
		throw new Error(
			`REAUTHENTICATION_TTL ${JSON.stringify(ttlValue)} is not a duration`,
		);
	}

	return reauthenticationTtl;
}

/**
 * Records that the session `sessionToken` of `userId` proved its user now.
 *
 * @throws ReauthenticationRequiredError when the session is not the user's
 * live one
 */
export async function recordReauthentication(
	knex: Knex,
	sessionToken: string | undefined,
	userId: string,
): Promise<void> {
	if (!sessionToken) {
		throw new ReauthenticationRequiredError();
	}

	const updatedCount = await knex('directus_sessions')
		.update({ last_reauthentication: new Date() })
		.where('token', sessionToken)
		.andWhere('user', userId)
		.andWhere('expires', '>=', new Date());

	if (updatedCount === 0) {
		throw new ReauthenticationRequiredError();
	}
}

/**
 * 5 A: the digest an SSO proof's flow cookie names its session by, so the
 * cookie never carries the session's token.
 *
 * `toSessionDigest('ada-session')` → `'ca0395ac…125a'`
 */
export function toSessionDigest(sessionToken: string): string {
	return createHash('sha256').update(sessionToken)
		.digest('hex');
}

/**
 * 5 A: records the proof on the live session of `userId` whose digest is
 * `sessionDigest`, as recordReauthentication does by token.
 *
 * @throws ReauthenticationRequiredError when no live session of the user has
 * that digest
 */
export async function recordDigestReauthentication(
	knex: Knex,
	sessionDigest: string | undefined,
	userId: string,
): Promise<void> {
	const liveSessions: { token: string }[] = await knex
		.select('token')
		.from('directus_sessions')
		.where('user', userId)
		.andWhere('expires', '>=', new Date());

	await recordReauthentication(
		knex,
		liveSessions.find((liveSession) => {
			return toSessionDigest(liveSession.token) === sessionDigest;
		})?.token,
		userId,
	);
}
