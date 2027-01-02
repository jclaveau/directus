import { isNil, sortBy } from "../utils/lodash-es-used.js";
import { IDENTITIES_COLLECTION, MAIL_LINK_IDENTITY_KIND } from "../auth/utils/stored-user-identities.js";
import { EMAILS_COLLECTION } from "../auth/utils/stored-user-emails.js";
import { isValidUuid } from "../utils/is-valid-uuid.js";
import { flushResponseCacheAfterCommit } from "../utils/clear-caches-after-commit.js";
import { refuseMaskedSecrets } from "../utils/masked-secrets.js";
import { validateUserKeys } from "../utils/validate-keys.js";
import { ItemsService } from "./items.js";
import { readChangedValues, readRelationKey } from "../utils/nested-row-changes.js";
import { readWrittenUserIds, refuseStaleReauthentication } from "../auth/utils/reauthentication.js";
import { createInTransaction, isDatedRow, writeCreationDates } from "../utils/dated-creates.js";
import { transactionEmittingActions } from "../utils/transaction-emitting-actions.js";
import { flagProvedAddressContact } from "./proven-addresses.js";
import { useEnv } from "@directus/env";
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
/** 46 B: the delete of an address, which takes its identities, stays allowed */
function refuseIdentityDelete(accountability) {
	if (useEnv()["USER_IDENTITY_DELETE_ALLOWED"] === false && accountability !== null && accountability.admin !== true) throw new ForbiddenError({ reason: "Only an administrator deletes an identity: USER_IDENTITY_DELETE_ALLOWED is false" });
}
/** 168 A: an identity is the proof an SSO login left, nobody rewrites it */
function refuseIdentityWrite(identityRows) {
	for (const identityRow of identityRows) {
		const refusedKey = Object.keys(identityRow).find((identityKey) => identityKey !== "id");
		if (refusedKey !== void 0) throw new InvalidPayloadError({ reason: `You can't change the ${JSON.stringify(refusedKey)} value manually` });
	}
}
function isMailLink({ kind }) {
	return kind === MAIL_LINK_IDENTITY_KIND;
}
/**
* 238.1 A: the addresses a delete takes proofs from, one entry per address,
* named by the first removed login proving it, else by its mail-link identity.
*/
function groupRemovedProofs(identityRows, deletedIds, removerId) {
	const removedProofs = [];
	const namingRows = sortBy(identityRows, ({ kind }) => {
		return kind === MAIL_LINK_IDENTITY_KIND;
	});
	for (const identityRow of namingRows) {
		if (!deletedIds.includes(identityRow.id) || identityRow.email === null) continue;
		if (removedProofs.some(({ addressId }) => addressId === identityRow.email)) continue;
		removedProofs.push({
			identityIds: deletedIds,
			addressId: identityRow.email,
			kind: identityRow.kind,
			isRemovedByOwner: removerId === identityRow.user
		});
	}
	return removedProofs;
}
/**
* Point 2 A: the identity rules hold for every writer of
* `directus_user_identities` through this service. A flow's item operations
* write through a plain `ItemsService` and skip them (#651).
*/
var UserIdentitiesService = class UserIdentitiesService extends ItemsService {
	/** 238.1 A: the owner whose own endpoint deletes with no accountability */
	removingOwnerId = null;
	constructor(options) {
		super(IDENTITIES_COLLECTION, options);
	}
	async createMany(data, opts = {}) {
		const keepsDate = (identityRow) => {
			return isDatedRow(identityRow) && (isMailLink(identityRow) || this.accountability?.admin === true);
		};
		if (!this.knex.isTransaction && data.some(keepsDate)) return await createInTransaction(this.knex, opts, (trx, trxOpts) => {
			return new UserIdentitiesService({
				knex: trx,
				schema: this.schema,
				accountability: this.accountability
			}).createMany(data, trxOpts);
		});
		let identityRows = data;
		if (this.accountability !== null && this.accountability.admin !== true) opts.preMutationError ??= new InvalidPayloadError({ reason: IDENTITY_WRITE_FLOWS_REASON });
		else try {
			refuseMaskedSecrets(data, ["auth_data"]);
			validateUserKeys(this.schema, data);
			validateUserKeys(this.schema, data, "user_verified");
			await refuseStaleReauthentication(this.knex, this.accountability, readWrittenUserIds(data));
			if (this.accountability !== null) identityRows = await this.linkProvedAddresses(data, this.accountability);
		} catch (error) {
			opts.preMutationError ??= error;
			if (data.some(isMailLink)) throw opts.preMutationError;
		}
		const writtenKeys = await super.createMany(identityRows, opts);
		await writeCreationDates(this.knex, IDENTITIES_COLLECTION, identityRows, writtenKeys, keepsDate);
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		return writtenKeys;
	}
	/**
	* 246 A: an admin's mail-link identity names the address it proves; its
	* `value` is that address's id, and the admin verified it unless it says who.
	* 247 C: the address a login identity proves is its account's too.
	*
	* @throws InvalidPayloadError on no address, one of another account, or a
	* `value` other than its id
	*/
	async linkProvedAddresses(identityRows, adminAccountability) {
		const addressIds = identityRows.flatMap((identityRow) => {
			const addressId = readRelationKey(identityRow.email);
			if (addressId === void 0) {
				if (isMailLink(identityRow)) throw new InvalidPayloadError({ reason: "A mail-link identity needs the \"email\" it proves" });
				if (!isNil(identityRow.email)) throw new InvalidPayloadError({ reason: `The "email" of an identity is the id of an address, not ${JSON.stringify(identityRow.email)}` });
				return [];
			}
			return [addressId];
		});
		if (addressIds.length === 0) return identityRows;
		const addressRows = await this.knex.select("id", "user").from(EMAILS_COLLECTION).whereIn("id", addressIds.filter(isValidUuid));
		return identityRows.map((identityRow) => {
			const { email, user, value, user_verified } = identityRow;
			const addressId = readRelationKey(email);
			if (addressId === void 0) return identityRow;
			const provedRow = addressRows.find((addressRow) => {
				return addressRow.id === addressId.toLowerCase() && addressRow.user === readRelationKey(user)?.toLowerCase();
			});
			if (provedRow === void 0) throw new InvalidPayloadError({ reason: `The address ${JSON.stringify(addressId)} isn't one of the account's` });
			if (!isMailLink(identityRow)) return identityRow;
			if (value !== void 0 && String(value).toLowerCase() !== provedRow.id) throw new InvalidPayloadError({ reason: `The "value" of a mail-link identity is the id of its address, not ${JSON.stringify(value)}` });
			return {
				...identityRow,
				value: provedRow.id,
				user_verified: user_verified === void 0 ? adminAccountability.user : user_verified
			};
		});
	}
	async updateGroups(groups, opts = {}) {
		const changedGroups = [...groups];
		for (const [groupIndex, { data, keys }] of groups.entries()) try {
			refuseMaskedSecrets([data], ["auth_data"]);
			if (this.accountability?.admin === true && Object.keys(data).some((identityKey) => identityKey !== "id")) changedGroups[groupIndex] = {
				keys,
				data: await readChangedValues(this, IDENTITIES_COLLECTION, keys, data)
			};
			if (this.accountability !== null) refuseIdentityWrite([changedGroups[groupIndex].data]);
		} catch (error) {
			opts.preMutationErrorsByKey ??= /* @__PURE__ */ new Map();
			for (const identityKey of keys) if (!opts.preMutationErrorsByKey.has(String(identityKey))) opts.preMutationErrorsByKey.set(String(identityKey), error);
		}
		const writtenKeys = await super.updateGroups(changedGroups, opts);
		if (changedGroups.some(({ data }) => {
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
	* identities, the one committing second is refused. Its addresses are locked
	* first, as a delete of an address does: the two never wait on each other.
	*
	* @throws ForbiddenError for a user under USER_IDENTITY_DELETE_ALLOWED false
	* @throws InvalidPayloadError naming the account's last identity, or the
	* contact address TFA needs verified (433 A)
	*/
	async validateKeysToDelete(keys, { bypassEmitAction }, trx) {
		refuseIdentityDelete(this.accountability);
		const addressRows = await trx.select("id", "user").from(EMAILS_COLLECTION).whereIn("user", trx.select("user").from(IDENTITIES_COLLECTION).whereIn("id", keys)).forUpdate();
		const identityRows = await trx.select("id", "user", "kind", "email").from(IDENTITIES_COLLECTION).whereIn("user", trx.select("user").from(IDENTITIES_COLLECTION).whereIn("id", keys)).forUpdate();
		const deletedIds = keys.map((key) => String(key).toLowerCase());
		const accountRows = identityRows.filter(({ kind }) => {
			return kind !== MAIL_LINK_IDENTITY_KIND;
		});
		await refuseStaleReauthentication(trx, this.accountability, identityRows.filter((identityRow) => deletedIds.includes(identityRow.id)).map(({ user }) => user));
		const lastRow = accountRows.filter((accountRow) => {
			return deletedIds.includes(accountRow.id) && accountRows.every((keptRow) => {
				return keptRow.user !== accountRow.user || deletedIds.includes(keptRow.id);
			});
		}).find((accountRow) => {
			return !addressRows.some(({ user }) => user === accountRow.user);
		});
		if (lastRow !== void 0) throw new InvalidPayloadError({ reason: `The identity ${JSON.stringify(lastRow.id)} is the account's last way to log in: add an address first` });
		for (const removedProof of groupRemovedProofs(identityRows, deletedIds, this.removingOwnerId ?? this.accountability?.user ?? null)) await flagProvedAddressContact({
			knex: trx,
			schema: this.schema,
			bypassEmitAction
		}, removedProof);
	}
	/**
	* Point 4: removes one of the account's identities and the sessions it
	* opened.
	*
	* @throws ForbiddenError when the identity isn't the account's, or for a user
	* under USER_IDENTITY_DELETE_ALLOWED false
	* @throws InvalidPayloadError when it is the account's last way to log in, or
	* proves the contact address TFA needs verified (433 A)
	*/
	async removeAccountIdentity(userId, identityId) {
		refuseIdentityDelete(this.accountability);
		await refuseStaleReauthentication(this.knex, this.accountability, [userId]);
		await transactionEmittingActions(this.knex, async (trx, bypassEmitAction) => {
			if ((isValidUuid(identityId) ? await trx.select("id").from(IDENTITIES_COLLECTION).where({
				id: identityId,
				user: userId
			}).first() : void 0) === void 0) throw new ForbiddenError({ reason: `The identity ${JSON.stringify(identityId)} isn't one of the account's` });
			const identitiesService = systemIdentitiesService({
				knex: trx,
				schema: this.schema
			});
			identitiesService.removingOwnerId = userId;
			await identitiesService.deleteOne(identityId, { bypassEmitAction });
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