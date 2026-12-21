import { useEnv } from '@directus/env';
import { ReauthenticationRequiredError } from '@directus/errors';
import type { Accountability } from '@directus/types';
import type { Knex } from 'knex';
import { getMilliseconds } from '../../utils/get-milliseconds.js';
import { readRelationKey } from '../../utils/nested-row-changes.js';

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

	if (await readReauthenticationExpiry(knex, accountability) === null) {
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

	// 6 A: the latest proof of any session of its login
	const provenSession = await knex
		.select('proof.last_reauthentication')
		.from('directus_sessions AS session')
		.join('directus_sessions AS proof', 'proof.login_id', 'session.login_id')
		.where('session.token', accountability.session)
		.andWhere('session.user', accountUser)
		.andWhere('session.expires', '>=', new Date())
		.andWhere(
			'proof.last_reauthentication',
			'>=',
			new Date(Date.now() - reauthenticationTtl),
		)
		.orderBy('proof.last_reauthentication', 'desc')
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
		const writtenUser = readRelationKey(user);

		return writtenUser === undefined
			? []
			: [writtenUser];
	});
}

/**
 * REAUTHENTICATION_TTL in milliseconds; the boot already refused a malformed one
 *
 * @throws Error naming the value when it does not parse
 */
export function readReauthenticationTtl(): number {
	const ttlValue = useEnv()['REAUTHENTICATION_TTL'];
	const reauthenticationTtl = getMilliseconds(ttlValue);

	if (reauthenticationTtl === undefined) { // bb-unit-only: the boot refuses it first
		throw new Error(
			`REAUTHENTICATION_TTL ${JSON.stringify(ttlValue)} is not a duration`,
		);
	}

	return reauthenticationTtl;
}

/**
 * 6 A: the login the live session `sessionToken` of `userId` comes from, kept
 * by every session its refreshes open; `undefined` when it is not the user's
 * live session.
 *
 * `readLoginId(knex, 'ada-session', 'ada')` → `'ada-login'`
 */
export async function readLoginId(
	knex: Knex,
	sessionToken: string,
	userId: string,
): Promise<string | undefined> {
	const liveSession: { login_id: string | null } | undefined = await knex
		.select('login_id')
		.from('directus_sessions')
		.where('token', sessionToken)
		.andWhere('user', userId)
		.andWhere('expires', '>=', new Date())
		.first();

	return liveSession?.login_id ?? undefined;
}

/**
 * 451 A: whether the login `loginId` still has a live session of `userId`; a
 * logout, or a reset ending the account's sessions, leaves it none.
 *
 * `hasLiveLoginSession(knex, 'ada-login', 'ada')` → `true`
 */
export async function hasLiveLoginSession(
	knex: Knex,
	loginId: string,
	userId: string,
): Promise<boolean> {
	const liveSession: { token: string } | undefined = await knex
		.select('token')
		.from('directus_sessions')
		.where('login_id', loginId)
		.andWhere('user', userId)
		.andWhere('expires', '>=', new Date())
		.first();

	return liveSession !== undefined;
}

/**
 * 451 A: whether `userId` is active still; a suspension ends its sessions too,
 * which a link's callback names as the suspension it is (38 A).
 */
export async function isUserActive(knex: Knex, userId: string): Promise<boolean> {
	const userRow: { status: string } | undefined = await knex
		.select('status')
		.from('directus_users')
		.where('id', userId)
		.first();

	return userRow?.status === 'active';
}

/**
 * Records that the session `sessionToken` of `userId` proved its user now, on
 * every live session of its login (6 A).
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

	await recordLoginReauthentication(
		knex,
		await readLoginId(knex, sessionToken, userId),
		userId,
	);
}

/**
 * 6 A: records the proof on every live session of `userId` the login
 * `loginId` opened, so a refresh between an SSO proof's start and its
 * callback keeps it; the flow cookie names the login, never the token (5 A).
 *
 * @throws ReauthenticationRequiredError when the login has no live session of
 * the user
 */
export async function recordLoginReauthentication(
	knex: Knex,
	loginId: string | undefined,
	userId: string,
): Promise<void> {
	if (!loginId) {
		throw new ReauthenticationRequiredError();
	}

	const updatedCount = await knex('directus_sessions')
		.update({ last_reauthentication: new Date() })
		.where('login_id', loginId)
		.andWhere('user', userId)
		.andWhere('expires', '>=', new Date());

	if (updatedCount === 0) {
		throw new ReauthenticationRequiredError();
	}
}
