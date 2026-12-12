import { EMAILS_COLLECTION } from "../auth/utils/user-emails.js";
import { transaction } from "../utils/transaction.js";
import { IDENTITIES_COLLECTION } from "../auth/utils/user-identities.js";
import { flushResponseCacheAfterCommit } from "../utils/clear-caches-after-commit.js";
import { ItemsService } from "./items.js";
import { readWrittenUserIds, refuseStaleReauthentication } from "../auth/utils/reauthentication.js";
import { ForbiddenError, InvalidPayloadError } from "@directus/errors";

//#region src/services/user-identities.ts
/**
* Rule 15 B: the keys a write changes the account's identities by; the SSO
* fields and a rotated refresh token flush nothing.
*/
const FLUSHING_IDENTITY_KEYS = [
	"kind",
	"value",
	"user",
	"email"
];
/** 79 B, 88 A': the user is the aggregate of its identities */
const IDENTITY_WRITE_FLOWS_REASON = "Only the register, login and invite flows write an identity";
/** 168 A: an identity is the proof an SSO login left, nobody rewrites it */
function refuseIdentityWrite(identityRows) {
	for (const identityRow of identityRows) {
		const refusedKey = Object.keys(identityRow).find((identityKey) => identityKey !== "id");
		if (refusedKey !== void 0) throw new InvalidPayloadError({ reason: `You can't change the ${JSON.stringify(refusedKey)} value manually` });
	}
}
/**
* Point 2 A: the identity rules hold for every writer of
* `directus_user_identities`, the users endpoints, an extension or a flow.
*/
var UserIdentitiesService = class extends ItemsService {
	constructor(options) {
		super(IDENTITIES_COLLECTION, options);
	}
	async createMany(data, opts = {}) {
		if (this.accountability !== null && this.accountability.admin !== true) opts.preMutationError ??= new InvalidPayloadError({ reason: IDENTITY_WRITE_FLOWS_REASON });
		else try {
			await refuseStaleReauthentication(this.knex, this.accountability, readWrittenUserIds(data));
		} catch (error) {
			opts.preMutationError ??= error;
		}
		const writtenKeys = await super.createMany(data, opts);
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	async updateGroups(groups, opts = {}) {
		for (const { data, keys } of groups) try {
			if (this.accountability !== null) refuseIdentityWrite([data]);
		} catch (error) {
			opts.preMutationErrorsByKey ??= /* @__PURE__ */ new Map();
			for (const key of keys) if (!opts.preMutationErrorsByKey.has(String(key))) opts.preMutationErrorsByKey.set(String(key), error);
		}
		const writtenKeys = await super.updateGroups(groups, opts);
		if (groups.some(({ data }) => {
			return Object.keys(data).some((identityKey) => {
				return FLUSHING_IDENTITY_KEYS.includes(identityKey);
			});
		})) await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	async deleteMany(keys, opts = {}) {
		const writtenKeys = await super.deleteMany(keys, opts);
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* Point 6 A: an account keeps a way to log in, another identity or an
	* address its password is reset by. Rule 14 A: its rows are locked in the
	* delete's transaction, so of two deletes of an account's last two
	* identities, the one committing second is refused.
	*
	* @throws InvalidPayloadError naming the account's last identity
	*/
	async validateKeysToDelete(keys, _opts, trx) {
		const accountRows = await trx.select("id", "user").from(IDENTITIES_COLLECTION).whereIn("user", trx.select("user").from(IDENTITIES_COLLECTION).whereIn("id", keys)).forUpdate();
		const deletedIds = keys.map((key) => String(key).toLowerCase());
		await refuseStaleReauthentication(trx, this.accountability, accountRows.filter((accountRow) => deletedIds.includes(accountRow.id)).map(({ user }) => user));
		const lastRows = accountRows.filter((accountRow) => {
			return deletedIds.includes(accountRow.id) && accountRows.every((keptRow) => {
				return keptRow.user !== accountRow.user || deletedIds.includes(keptRow.id);
			});
		});
		if (lastRows.length === 0) return;
		const addressHolders = await trx.distinct("user").from(EMAILS_COLLECTION).whereIn("user", lastRows.map(({ user }) => user));
		const lastRow = lastRows.find((accountRow) => {
			return !addressHolders.some(({ user }) => user === accountRow.user);
		});
		if (lastRow !== void 0) throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(lastRow.id)} is the account's last way to log in: add an address first` });
	}
	/**
	* Point 4: removes one of the account's identities and the sessions it
	* opened.
	*
	* @throws ForbiddenError when the identity isn't the account's
	* @throws InvalidPayloadError when it is the account's last way to log in
	*/
	async removeAccountIdentity(userId, identityId) {
		await refuseStaleReauthentication(this.knex, this.accountability, [userId]);
		await transaction(this.knex, async (trx) => {
			if (await trx.select("id").from(IDENTITIES_COLLECTION).where({
				id: identityId,
				user: userId
			}).first() === void 0) throw new ForbiddenError({ reason: `The identity ${JSON.stringify(identityId)} isn't one of the account's` });
			await systemIdentitiesService({
				knex: trx,
				schema: this.schema
			}).deleteOne(identityId);
		});
	}
};
/**
* Null accountability: an identity write the account's owner asked through
* its own endpoints, checked there, writes no revision.
*/
function systemIdentitiesService(context) {
	return new UserIdentitiesService({
		knex: context.knex,
		schema: context.schema,
		accountability: null
	});
}

//#endregion
export { IDENTITY_WRITE_FLOWS_REASON, UserIdentitiesService, refuseIdentityWrite, systemIdentitiesService };