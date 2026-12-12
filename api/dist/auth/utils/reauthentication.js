import { getMilliseconds } from "../../utils/get-milliseconds.js";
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
	if (!accountUser || !writtenUserIds.map(String).includes(accountUser)) return;
	if (!accountability.session) throw new ReauthenticationRequiredError();
	if (await knex.select("token").from("directus_sessions").where("token", accountability.session).andWhere("user", accountUser).andWhere("expires", ">=", /* @__PURE__ */ new Date()).andWhere("last_reauthentication", ">=", new Date(Date.now() - readReauthenticationTtl())).first() === void 0) throw new ReauthenticationRequiredError();
}
/**
* The users rows are written to: a key, or `{ id }` as GraphQL nests it.
*
* `[{ user: 'ada' }, { user: { id: 'bob' } }, {}]` → `['ada', 'bob']`
*/
function readWrittenUserIds(writtenRows) {
	return writtenRows.flatMap(({ user }) => {
		const writtenUser = readWrittenUserId(user);
		return writtenUser === void 0 ? [] : [writtenUser];
	});
}
/**
* The user a row is written to: a key, or `{ id }` as GraphQL nests it.
*
* `'ada'` → `'ada'`, `{ id: 'bob' }` → `'bob'`, `null` → `undefined`
*/
function readWrittenUserId(user) {
	const writtenUser = typeof user === "object" && user !== null ? user.id : user;
	return typeof writtenUser === "string" ? writtenUser : void 0;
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
* Records that the session `sessionToken` of `userId` proved its user now.
*
* @throws ReauthenticationRequiredError when the session is not the user's
* live one
*/
async function recordReauthentication(knex, sessionToken, userId) {
	if (!sessionToken) throw new ReauthenticationRequiredError();
	if (await knex("directus_sessions").update({ last_reauthentication: /* @__PURE__ */ new Date() }).where("token", sessionToken).andWhere("user", userId).andWhere("expires", ">=", /* @__PURE__ */ new Date()) === 0) throw new ReauthenticationRequiredError();
}

//#endregion
export { readReauthenticationTtl, readWrittenUserId, readWrittenUserIds, recordReauthentication, refuseStaleReauthentication };