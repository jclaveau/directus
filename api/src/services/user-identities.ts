import {
	type DirectusError,
	ForbiddenError,
	InvalidPayloadError,
} from '@directus/errors';
import type {
	AbstractServiceOptions,
	Accountability,
	ActionEventParams,
	MutationOptions,
	PrimaryKey,
	UpdateGroup,
} from '@directus/types';
import type { Knex } from 'knex';
import {
	readWrittenUserId,
	readWrittenUserIds,
	refuseStaleReauthentication,
} from '../auth/utils/reauthentication.js';
import {
	flagProvedAddressPrimary,
	type RemovedAddressProof,
} from '../auth/utils/proven-addresses.js';
import { EMAILS_COLLECTION } from '../auth/utils/user-emails.js';
import {
	IDENTITIES_COLLECTION,
	MAIL_LINK_IDENTITY_KIND,
} from '../auth/utils/user-identities.js';
import type { UserIdentity } from '../types/index.js';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import {
	createInTransaction,
	isDatedRow,
	writeCreationDates,
} from '../utils/dated-creates.js';
import { isValidUuid } from '../utils/is-valid-uuid.js';
import { isNil, sortBy } from '../utils/lodash-es-used.js';
import { refuseMaskedSecrets } from '../utils/masked-secrets.js';
import { readChangedValues } from '../utils/nested-row-changes.js';
import { transactionHoldingActions } from '../utils/transaction-holding-actions.js';
import { emitActionEvents, ItemsService } from './items.js';

/**
 * Rule 15 B: the keys a write changes the account's identities by; the SSO
 * fields and a rotated refresh token flush nothing.
 */
const FLUSHING_IDENTITY_KEYS = ['kind', 'value', 'user', 'email'];

/** 79 B, 88 A': the user is the aggregate of its identities */
export const IDENTITY_WRITE_FLOWS_REASON = 'Only the register, login and'
	+ ' invite flows write an identity';

/** a: a mail-link identity proves its address, it leaves with the address */
function createMailLinkDeleteError(identityId: string) {
	return new InvalidPayloadError({
		reason: `The identity ${JSON.stringify(identityId)} proves an address:`
			+ ' remove the address instead',
	});
}

/** 168 A: an identity is the proof an SSO login left, nobody rewrites it */
export function refuseIdentityWrite(identityRows: Partial<UserIdentity>[]): void {
	for (const identityRow of identityRows) {
		const refusedKey = Object.keys(identityRow)
			.find((identityKey) => identityKey !== 'id');

		if (refusedKey !== undefined) {
			throw new InvalidPayloadError({
				reason: `You can't change the ${JSON.stringify(refusedKey)} value manually`,
			});
		}
	}
}

function isMailLink({ kind }: Partial<UserIdentity>): boolean {
	return kind === MAIL_LINK_IDENTITY_KIND;
}

type IdentityLockRow = {
	id: string;
	user: string;
	kind: string;
	email: string | null;
};

/**
 * 238.1 A: the addresses a delete takes proofs from, one entry per address,
 * named by the first removed login proving it, else by its mail-link identity.
 */
function groupRemovedProofs(
	identityRows: IdentityLockRow[],
	deletedIds: string[],
	removerId: Accountability['user'],
): RemovedAddressProof[] {
	const removedProofs: RemovedAddressProof[] = [];

	// Logins first, whichever order the rows are read in
	const namingRows = sortBy(identityRows, ({ kind }) => {
		return kind === MAIL_LINK_IDENTITY_KIND;
	});

	for (const identityRow of namingRows) {
		if (!deletedIds.includes(identityRow.id) || identityRow.email === null) {
			continue;
		}

		if (removedProofs.some(({ addressId }) => addressId === identityRow.email)) {
			continue;
		}

		removedProofs.push({
			// All of them: none proves the address the primary moves to
			identityIds: deletedIds,
			addressId: identityRow.email,
			kind: identityRow.kind,
			isRemovedByOwner: removerId === identityRow.user,
		});
	}

	return removedProofs;
}

/**
 * Point 2 A: the identity rules hold for every writer of
 * `directus_user_identities` through this service. A flow's item operations
 * write through a plain `ItemsService` and skip them (#651).
 */
export class UserIdentitiesService extends ItemsService<UserIdentity> {
	/** 238.1 A: the owner whose own endpoint deletes with no accountability */
	private removingOwnerId: string | null = null;

	constructor(options: AbstractServiceOptions) {
		super(IDENTITIES_COLLECTION, options);
	}

	override async createMany(
		data: Partial<UserIdentity>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		// Stamped by any other writer: only an import knows an earlier date
		const keepsDate = (identityRow: Partial<UserIdentity>) => {
			return isDatedRow(identityRow)
				&& (isMailLink(identityRow) || this.accountability?.admin === true);
		};

		if (!this.knex.isTransaction && data.some(keepsDate)) {
			return await createInTransaction(this.knex, opts, (trx, trxOpts) => {
				return new UserIdentitiesService({
					knex: trx,
					schema: this.schema,
					accountability: this.accountability,
				}).createMany(data, trxOpts);
			});
		}

		let identityRows = data;

		// 79 B, 88 A': a non-admin's grant never writes an identity, nested or not
		if (this.accountability !== null && this.accountability.admin !== true) {
			opts.preMutationError ??= new InvalidPayloadError({
				reason: IDENTITY_WRITE_FLOWS_REASON,
			}) as DirectusError<any>;
		}
		else {
			try {
				refuseMaskedSecrets(data, ['auth_data']);

				// 189 A: `/items` adds an own identity as `/users/me` would
				await refuseStaleReauthentication(
					this.knex,
					this.accountability,
					readWrittenUserIds(data),
				);

				// The api's own flows, with no accountability, fill the row themselves
				if (this.accountability !== null) {
					identityRows = await this.linkProvedAddresses(data, this.accountability);
				}
			}
			catch (error: any) {
				opts.preMutationError ??= error;

				// Held, it would come after "Value is required": no `value` is filled
				if (data.some(isMailLink)) {
					throw opts.preMutationError;
				}
			}
		}

		const writtenKeys = await super.createMany(identityRows, opts);

		await writeCreationDates(
			this.knex,
			IDENTITIES_COLLECTION,
			identityRows,
			writtenKeys,
			keepsDate,
		);

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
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
	private async linkProvedAddresses(
		identityRows: Partial<UserIdentity>[],
		adminAccountability: Accountability,
	): Promise<Partial<UserIdentity>[]> {
		const addressIds = identityRows.flatMap((identityRow) => {
			const addressId = readWrittenUserId(identityRow.email);

			if (addressId === undefined) {
				if (isMailLink(identityRow)) {
					throw new InvalidPayloadError({
						reason: 'A mail-link identity needs the "email" it proves',
					});
				}

				// An address written by its identity would name its account freely
				if (!isNil(identityRow.email)) {
					throw new InvalidPayloadError({
						reason: 'The "email" of an identity is the id of an address, not'
							+ ` ${JSON.stringify(identityRow.email)}`,
					});
				}

				return [];
			}

			return [addressId];
		});

		if (addressIds.length === 0) {
			return identityRows;
		}

		const addressRows: { id: string; user: string }[] = await this.knex
			.select('id', 'user')
			.from(EMAILS_COLLECTION)
			// Postgres fails on an id that is no uuid
			.whereIn('id', addressIds.filter(isValidUuid));

		return identityRows.map((identityRow) => {
			const { email, user, value, user_verified } = identityRow;
			const addressId = readWrittenUserId(email);

			if (addressId === undefined) {
				return identityRow;
			}

			const provedRow = addressRows.find((addressRow) => {
				return addressRow.id === addressId.toLowerCase()
					&& addressRow.user === readWrittenUserId(user)?.toLowerCase();
			});

			if (provedRow === undefined) {
				throw new InvalidPayloadError({
					reason: `The address ${JSON.stringify(addressId)} isn't one of the`
						+ ' account\'s',
				});
			}

			if (!isMailLink(identityRow)) {
				return identityRow;
			}

			if (value !== undefined
				&& String(value).toLowerCase() !== provedRow.id) {
				throw new InvalidPayloadError({
					reason: 'The "value" of a mail-link identity is the id of its'
						+ ` address, not ${JSON.stringify(value)}`,
				});
			}

			return {
				...identityRow,
				value: provedRow.id,
				user_verified: user_verified === undefined
					? adminAccountability.user
					: user_verified,
			};
		});
	}

	override async updateGroups(
		groups: UpdateGroup<UserIdentity>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		const changedGroups = [...groups];

		for (const [groupIndex, { data, keys }] of groups.entries()) {
			try {
				refuseMaskedSecrets([data], ['auth_data']);

				if (this.accountability?.admin === true
					&& Object.keys(data).some((identityKey) => identityKey !== 'id')) {
					changedGroups[groupIndex] = {
						keys,
						data: await readChangedValues(
							this,
							IDENTITIES_COLLECTION,
							keys,
							data,
						),
					};
				}

				// The api's own writes, with no accountability, set the SSO fields
				if (this.accountability !== null) {
					refuseIdentityWrite([changedGroups[groupIndex]!.data]);
				}
			}
			catch (error: any) {
				opts.preMutationErrorsByKey ??= new Map();

				for (const key of keys) {
					if (!opts.preMutationErrorsByKey.has(String(key))) {
						opts.preMutationErrorsByKey.set(String(key), error);
					}
				}
			}
		}

		const writtenKeys = await super.updateGroups(changedGroups, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
		if (changedGroups.some(({ data }) => {
			return Object.keys(data).some((identityKey) => {
				return FLUSHING_IDENTITY_KEYS.includes(identityKey);
			});
		})) {
			await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		}

		return writtenKeys;
	}

	override async deleteMany(
		keys: PrimaryKey[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		const writtenKeys = await super.deleteMany(keys, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the identities untagged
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
	 * @throws InvalidPayloadError naming the account's last identity
	 */
	protected override async validateKeysToDelete(
		keys: PrimaryKey[],
		{ bypassEmitAction }: MutationOptions,
		trx: Knex,
	): Promise<void> {
		// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent deletes of one
		// account's identities both read the rows before either deletes
		const addressRows: { id: string; user: string }[] = await trx
			.select('id', 'user')
			.from(EMAILS_COLLECTION)
			.whereIn(
				'user',
				trx.select('user').from(IDENTITIES_COLLECTION)
					.whereIn('id', keys),
			)
			.forUpdate();

		const identityRows: IdentityLockRow[] = await trx
			.select('id', 'user', 'kind', 'email')
			.from(IDENTITIES_COLLECTION)
			.whereIn(
				'user',
				trx.select('user').from(IDENTITIES_COLLECTION)
					.whereIn('id', keys),
			)
			.forUpdate();

		// Postgres matches a uuid key in any case and returns it lower-case
		const deletedIds = keys.map((key) => String(key).toLowerCase());

		const deletedMailLinkIdentity = identityRows.find((identityRow) => {
			return deletedIds.includes(identityRow.id)
				&& identityRow.kind === MAIL_LINK_IDENTITY_KIND;
		});

		// An admin's delete leaves the address unverified, the owner's is refused
		if (deletedMailLinkIdentity !== undefined
			&& this.accountability !== null
			&& this.accountability.admin !== true) {
			throw createMailLinkDeleteError(deletedMailLinkIdentity.id);
		}

		// f: a mail-link identity is no way to log in
		const accountRows = identityRows.filter(({ kind }) => {
			return kind !== MAIL_LINK_IDENTITY_KIND;
		});

		// 189 A: `/items` removes an own identity as `/users/me` would
		await refuseStaleReauthentication(
			trx,
			this.accountability,
			identityRows
				.filter((identityRow) => deletedIds.includes(identityRow.id))
				.map(({ user }) => user),
		);

		const lastRows = accountRows.filter((accountRow) => {
			return deletedIds.includes(accountRow.id)
				&& accountRows.every((keptRow) => {
					return keptRow.user !== accountRow.user
						|| deletedIds.includes(keptRow.id);
				});
		});

		const lastRow = lastRows.find((accountRow) => {
			return !addressRows.some(({ user }) => user === accountRow.user);
		});

		if (lastRow !== undefined) {
			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(lastRow.id)} is the account's`
					+ ' last way to log in: add an address first',
			});
		}

		// 238.1 A: last, so a refused delete tells the account nothing
		for (const removedProof of groupRemovedProofs(
			identityRows,
			deletedIds,
			this.removingOwnerId ?? this.accountability?.user ?? null,
		)) {
			await flagProvedAddressPrimary(
				{ knex: trx, schema: this.schema, bypassEmitAction },
				removedProof,
			);
		}
	}

	/**
	 * Point 4: removes one of the account's identities and the sessions it
	 * opened.
	 *
	 * @throws ForbiddenError when the identity isn't the account's
	 * @throws InvalidPayloadError when it is the account's last way to log in
	 */
	async removeAccountIdentity(
		userId: string,
		identityId: string,
	): Promise<void> {
		await refuseStaleReauthentication(this.knex, this.accountability, [userId]);

		const heldActionEvents: ActionEventParams[] = [];

		await transactionHoldingActions(this.knex, heldActionEvents, async (trx) => {
			// Postgres fails on an id that is no uuid
			const accountIdentity: { id: string; kind: string } | undefined
				= isValidUuid(identityId)
					? await trx
						.select('id', 'kind')
						.from(IDENTITIES_COLLECTION)
						.where({ id: identityId, user: userId })
						.first()
					: undefined;

			if (accountIdentity === undefined) {
				throw new ForbiddenError({
					reason: `The identity ${JSON.stringify(identityId)} isn't one of the`
						+ ' account\'s',
				});
			}

			if (accountIdentity.kind === MAIL_LINK_IDENTITY_KIND) {
				throw createMailLinkDeleteError(identityId);
			}

			const identitiesService = systemIdentitiesService({
				knex: trx,
				schema: this.schema,
			});

			identitiesService.removingOwnerId = userId;

			// Point 2 A: the service refuses the account's last way to log in
			await identitiesService.deleteOne(identityId, {
				bypassEmitAction: (actionEvent: ActionEventParams) => {
					heldActionEvents.push(actionEvent);
				},
			});
		});

		await emitActionEvents(heldActionEvents, {});
	}
}

/**
 * Null accountability: an identity write the account's owner asked through
 * its own endpoints, checked there, writes no revision.
 */
export function systemIdentitiesService(context: {
	knex: Knex;
	schema: AbstractServiceOptions['schema'];
}): UserIdentitiesService {
	return new UserIdentitiesService({
		knex: context.knex,
		schema: context.schema,
		accountability: null,
	});
}
