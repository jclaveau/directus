import { getMilliseconds } from "../../utils/get-milliseconds.js";
import { readRelationKey } from "../../utils/nested-row-changes.js";
import { useEnv } from "@directus/env";
import { ReauthenticationRequiredError } from "@directus/errors";

//#region src/auth/utils/reauthentication.ts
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
async function refuseStaleReauthentication(knex, accountability, writtenUserIds) {
	const accountUser = accountability?.user;
	const writesOwnAccount = writtenUserIds.some((writtenUserId) => {
		return String(writtenUserId).toLowerCase() === accountUser?.toLowerCase();
	});
	if (!accountUser || !writesOwnAccount) return;
	if (await readReauthenticationExpiry(knex, accountability) === null) throw new ReauthenticationRequiredError();
}
/**
* 230 A: how long the session `accountability` comes from still holds its
* proof, in ms left so the browser's clock does not matter; `null` with no
* session, no proof, or a proof older than `REAUTHENTICATION_TTL`.
*
* `readReauthenticationExpiry(knex, { user: 'ada', session: 'ada-session' })`
* with ada's session reauthenticated 1 minute ago, TTL 5m → `240000`
*/
async function readReauthenticationExpiry(knex, accountability) {
	const accountUser = accountability?.user;
	if (!accountUser || !accountability.session) return null;
	const reauthenticationTtl = readReauthenticationTtl();
	const provenSession = await knex.select("proof.last_reauthentication").from("directus_sessions AS session").join("directus_sessions AS proof", "proof.login_id", "session.login_id").where("session.token", accountability.session).andWhere("session.user", accountUser).andWhere("session.expires", ">=", /* @__PURE__ */ new Date()).andWhere("proof.last_reauthentication", ">=", new Date(Date.now() - reauthenticationTtl)).orderBy("proof.last_reauthentication", "desc").first();
	if (provenSession === void 0) return null;
	return new Date(provenSession.last_reauthentication).getTime() + reauthenticationTtl - Date.now();
}
/**
* The users rows are written to: a key, or `{ id }` as GraphQL nests it.
*
* `[{ user: 'ada' }, { user: { id: 'bob' } }, {}]` → `['ada', 'bob']`
*/
function readWrittenUserIds(writtenRows) {
	return writtenRows.flatMap(({ user }) => {
		const writtenUser = readRelationKey(user);
		return writtenUser === void 0 ? [] : [writtenUser];
	});
}
/**
* REAUTHENTICATION_TTL in milliseconds; the boot already refused a malformed one
*
* @throws Error naming the value when it does not parse
*/
function readReauthenticationTtl() {
	const ttlValue = useEnv()["REAUTHENTICATION_TTL"];
	const reauthenticationTtl = getMilliseconds(ttlValue);
	if (reauthenticationTtl === void 0) throw new Error(`REAUTHENTICATION_TTL ${JSON.stringify(ttlValue)} is not a duration`);
	return reauthenticationTtl;
}
/**
* 6 A: the login the live session `sessionToken` of `userId` comes from, kept
* by every session its refreshes open; `undefined` when it is not the user's
* live session.
*
* `readLoginId(knex, 'ada-session', 'ada')` → `'ada-login'`
*/
async function readLoginId(knex, sessionToken, userId) {
	return (await knex.select("login_id").from("directus_sessions").where("token", sessionToken).andWhere("user", userId).andWhere("expires", ">=", /* @__PURE__ */ new Date()).first())?.login_id ?? void 0;
}
/**
* 451 A: whether the login `loginId` still has a live session of `userId`; a
* logout, or a reset ending the account's sessions, leaves it none.
*
* `hasLiveLoginSession(knex, 'ada-login', 'ada')` → `true`
*/
async function hasLiveLoginSession(knex, loginId, userId) {
	return await knex.select("token").from("directus_sessions").where("login_id", loginId).andWhere("user", userId).andWhere("expires", ">=", /* @__PURE__ */ new Date()).first() !== void 0;
}
/**
* 451 A: whether `userId` is active still; a suspension ends its sessions too,
* which a link's callback names as the suspension it is (38 A).
*/
async function isUserActive(knex, userId) {
	return (await knex.select("status").from("directus_users").where("id", userId).first())?.status === "active";
}
/**
* Records that the session `sessionToken` of `userId` proved its user now, on
* every live session of its login (6 A).
*
* @throws ReauthenticationRequiredError when the session is not the user's
* live one
*/
async function recordReauthentication(knex, sessionToken, userId) {
	if (!sessionToken) throw new ReauthenticationRequiredError();
	await recordLoginReauthentication(knex, await readLoginId(knex, sessionToken, userId), userId);
}
/**
* 6 A: records the proof on every live session of `userId` the login
* `loginId` opened, so a refresh between an SSO proof's start and its
* callback keeps it; the flow cookie names the login, never the token (5 A).
*
* @throws ReauthenticationRequiredError when the login has no live session of
* the user
*/
async function recordLoginReauthentication(knex, loginId, userId) {
	if (!loginId) throw new ReauthenticationRequiredError();
	if (await knex("directus_sessions").update({ last_reauthentication: /* @__PURE__ */ new Date() }).where("login_id", loginId).andWhere("user", userId).andWhere("expires", ">=", /* @__PURE__ */ new Date()) === 0) throw new ReauthenticationRequiredError();
}

//#endregion
export { hasLiveLoginSession, isUserActive, readLoginId, readReauthenticationExpiry, readReauthenticationTtl, readWrittenUserIds, recordLoginReauthentication, recordReauthentication, refuseStaleReauthentication };