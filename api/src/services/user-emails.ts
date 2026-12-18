import {
	createError,
	ErrorCode,
	ForbiddenError,
	InvalidPayloadError,
	RecordNotUniqueError,
} from '@directus/errors';
import type {
	AbstractServiceOptions,
	ActionEventParams,
	MutationOptions,
	PrimaryKey,
	UpdateGroup,
} from '@directus/types';
import { FailedValidationError } from '@directus/validation';
import Joi from 'joi';
import type { Knex } from 'knex';
import {
	readWrittenUserId,
	readWrittenUserIds,
	refuseStaleReauthentication,
} from '../auth/utils/reauthentication.js';
import {
	EMAILS_COLLECTION,
	selectAddressProofs,
	type StoredUserEmail,
} from '../auth/utils/user-emails.js';
import {
	IDENTITIES_COLLECTION,
	MAIL_LINK_IDENTITY_KIND,
} from '../auth/utils/user-identities.js';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import {
	fireNestedActionEvents,
} from '../utils/clear-caches-then-fire-actions.js';
import { isMissingPrimaryKey } from '../utils/is-primary-key.js';
import { pick } from '../utils/lodash-es-used.js';
import { transaction } from '../utils/transaction.js';
import { recordAuthEvents } from './auth-events.js';
import { ItemsService } from './items.js';
import { systemIdentitiesService } from './user-identities.js';

type HeldEmailErrorExtensions = {
	collection: string;
	field: string;
	value: string;
};

/** 153 A: the account adding the address already holds it */
export const AddressVerifiedOnThisAccountError
	= createError<HeldEmailErrorExtensions>(
		ErrorCode.RecordNotUnique,
		({ value }) => `${JSON.stringify(value)} is already an address of this account.`,
		400,
	);

/** 153 A: another account holds the address */
export const AddressVerifiedOnOtherAccountError
	= createError<HeldEmailErrorExtensions>(
		ErrorCode.RecordNotUnique,
		({ value }) => `${JSON.stringify(value)} is already linked to another account.`,
		400,
	);

/**
 * Point 1 B: an account's first address first, the one flagged `primary`,
 * else the oldest, the smaller id on a tie; `findPrimaryEmail` of
 * `@directus/utils` orders addresses read in memory the same way.
 */
const FIRST_EMAIL_ORDER: { column: string; order: 'asc' | 'desc' }[] = [
	{ column: 'primary', order: 'desc' },
	{ column: 'date_created', order: 'asc' },
	{ column: 'id', order: 'asc' },
];

/** The only key of an address its owner writes after it is added */
const PATCHABLE_EMAIL_KEYS = ['primary'];

/** Rule 15 B: the keys a write changes the account's addresses by */
const FLUSHING_EMAIL_KEYS = ['address', 'primary', 'user'];

/** 79 B, 88 A': the user is the aggregate of its addresses */
export const EMAIL_WRITE_FLOWS_REASON = 'Only the register, login and'
	+ ' invite flows write an address';

/** Point 6 C: a nested or direct address update writes `primary` only */
export function refuseUnpatchableEmailKeys(
	addressRows: Partial<StoredUserEmail>[],
): void {
	for (const addressRow of addressRows) {
		const refusedKey = Object.keys(addressRow).find((addressKey) => {
			return addressKey !== 'id'
				&& !PATCHABLE_EMAIL_KEYS.includes(addressKey);
		});

		if (refusedKey !== undefined) {
			throw new InvalidPayloadError({
				reason: `You can't change the ${JSON.stringify(refusedKey)} value manually`,
			});
		}
	}

	refuseNonBooleanPrimary(addressRows);
}

/** Point 18 A: a string "false" sent as `verified` is truthy too */
export function refuseNonBooleanVerified(addressRows: SentUserEmail[]): void {
	const castedRow = addressRows.find((addressRow) => {
		return addressRow.verified !== undefined
			&& typeof addressRow.verified !== 'boolean';
	});

	if (castedRow !== undefined) {
		throw new InvalidPayloadError({ reason: '"verified" must be a boolean' });
	}
}

/** Point 18 A: Directus casts no type on write, a string "false" is truthy */
export function refuseNonBooleanPrimary(
	addressRows: Partial<StoredUserEmail>[],
): void {
	const castedRow = addressRows.find((addressRow) => {
		return addressRow.primary !== undefined
			&& typeof addressRow.primary !== 'boolean';
	});

	if (castedRow !== undefined) {
		throw new InvalidPayloadError({ reason: '"primary" must be a boolean' });
	}
}

/**
 * 101 A: an account holding addresses keeps one flagged primary; flagging
 * another address primary unflags it.
 *
 * @throws InvalidPayloadError naming the primary address a row unflags
 */
export function refusePrimaryUnflag(
	storedRows: Pick<StoredUserEmail, 'id' | 'primary'>[],
	updatedRows: Partial<StoredUserEmail>[],
): void {
	const unflaggedRow = storedRows.find((storedRow) => {
		return storedRow.primary && updatedRows.some((updatedRow) => {
			return String(updatedRow.id).toLowerCase()
				=== String(storedRow.id).toLowerCase()
				&& updatedRow.primary === false;
		});
	});

	if (unflaggedRow !== undefined) {
		throw new InvalidPayloadError({
			reason: `The address ${JSON.stringify(unflaggedRow.id)} is the account's`
				+ ' primary address: flag another one primary instead',
		});
	}
}

/** 102 B: an account holding several addresses flags one of them */
export const UNFLAGGED_ACCOUNT_REASON = 'An account with several addresses'
	+ ' flags one of them "primary"';

/** 102 B: an account flags one address primary, never two */
export const DOUBLY_FLAGGED_REASON = 'An account flags only one of its'
	+ ' addresses "primary"';

/** 102 B: the address rows of one account flag at most one primary */
export function refuseDoublyFlaggedPrimary(
	accountRows: Partial<StoredUserEmail>[],
): void {
	const flaggedRows = accountRows.filter(({ primary }) => primary === true);

	if (flaggedRows.length > 1) {
		throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
	}
}

const VERIFICATION_RECORD_KEYS = ['date_verified', 'user_verified'] as const;

/**
 * 90, 91 A': an admin's new address sends `verified: true`, and when and by
 * whom, for the mail-link identity proving it; no column holds them.
 */
const MAIL_LINK_INPUT_KEYS = ['verified', ...VERIFICATION_RECORD_KEYS] as const;

/** An address row as an admin sends it, the proof it holds included */
export type SentUserEmail = Partial<StoredUserEmail> & {
	verified?: unknown;
	date_verified?: unknown;
	user_verified?: unknown;
};

/** 92 C: an unverified address holds no record of who verified it, nor when */
export function refuseUnverifiedVerificationRecord(
	unverifiedRows: SentUserEmail[],
): void {
	for (const addressRow of unverifiedRows) {
		const recordKey = VERIFICATION_RECORD_KEYS.find((verificationKey) => {
			return addressRow[verificationKey] !== undefined
				&& addressRow[verificationKey] !== null;
		});

		if (recordKey !== undefined) {
			throw new InvalidPayloadError({
				reason: `An unverified address holds no ${JSON.stringify(recordKey)}`,
			});
		}
	}
}

export function refuseInvalidEmails(emailAddresses: string[]): void {
	const emailSchema = Joi.string().email()
		.required();

	for (const emailAddress of emailAddresses) {
		const { error } = emailSchema.validate(emailAddress);

		if (error) {
			throw new FailedValidationError({
				field: 'address',
				type: 'email',
				path: [],
			});
		}
	}
}

/**
 * Point 2 A: the address rules hold for every writer of
 * `directus_user_emails`, the users endpoints, an extension or a flow.
 */
export class UserEmailsService extends ItemsService<StoredUserEmail> {
	constructor(options: AbstractServiceOptions) {
		super(EMAILS_COLLECTION, options);
	}

	/** Point 8 A: the address an account is shown by, verified or not */
	async readPrimaryAddress(userId: string): Promise<string | null> {
		return await this.readFirstAddress(userId);
	}

	/** 171 A: a mail sent to the account waits for a verified address */
	async readMailAddress(userId: string): Promise<string | null> {
		return await this.readFirstAddress(userId, true);
	}

	private async readFirstAddress(
		userId: string,
		isProven = false,
	): Promise<string | null> {
		const addressQuery = this.knex
			.select('address')
			.from(EMAILS_COLLECTION)
			.where('user', userId);

		if (isProven) {
			addressQuery.whereExists(selectAddressProofs(this.knex));
		}

		const addressRow: Pick<StoredUserEmail, 'address'> | undefined
			= await addressQuery
				.orderBy(FIRST_EMAIL_ORDER)
				.first();

		return addressRow?.address ?? null;
	}

	/**
	 * An address belongs to one account only, case aside.
	 *
	 * @throws RecordNotUniqueError on an address sent twice
	 * @throws AddressVerifiedOnThisAccountError or
	 * AddressVerifiedOnOtherAccountError on an address held already, after
	 * whose account holds it
	 */
	async checkUniqueEmails(
		emailRows: {
			user?: StoredUserEmail['user'] | undefined;
			address: string;
		}[],
	): Promise<void> {
		const emailAddresses = emailRows.map((emailRow) => emailRow.address);

		const loweredAddresses = emailAddresses.map((emailAddress) => {
			return emailAddress.toLowerCase();
		});

		const duplicates = loweredAddresses.filter((value, index, array) => {
			return array.indexOf(value) !== index;
		});

		if (duplicates.length) {
			throw new RecordNotUniqueError({
				collection: EMAILS_COLLECTION,
				field: 'address',
				value: JSON.stringify(duplicates),
			});
		}

		// TODO(#610): SQLite's LOWER folds ASCII only, `ÉVE@x.io` misses `éve@x.io`
		const heldRows: Pick<StoredUserEmail, 'user' | 'address'>[] = await this.knex
			.select('user', 'address')
			.from(EMAILS_COLLECTION)
			.whereRaw(
				`LOWER(??) IN (${emailAddresses.map(() => 'LOWER(?)')})`,
				['address', ...emailAddresses],
			);

		const heldRow = heldRows[0];

		if (heldRow) {
			const addingRow = emailRows.find((emailRow) => {
				return emailRow.address.toLowerCase() === heldRow.address.toLowerCase();
			});

			const addingUser = readWrittenUserId(addingRow?.user);

			const HeldEmailError = addingUser === heldRow.user
				? AddressVerifiedOnThisAccountError
				: AddressVerifiedOnOtherAccountError;

			throw new HeldEmailError({
				collection: EMAILS_COLLECTION,
				field: 'address',
				value: heldRow.address,
			});
		}
	}

	override async createMany(
		data: SentUserEmail[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		if (!this.knex.isTransaction
			&& data.some(({ verified }) => verified === true)) {
			return await this.createWithProofs(data, opts);
		}

		let firstEmailRows: SentUserEmail[] = [];

		try {
			// 79 B, 88 A': a non-admin's grant never writes an address, nested or not
			if (this.accountability !== null
				&& this.accountability.admin !== true) {
				throw new InvalidPayloadError({ reason: EMAIL_WRITE_FLOWS_REASON });
			}

			// 189 A: `/items` adds an own address as `/users/me` would
			await refuseStaleReauthentication(
				this.knex,
				this.accountability,
				readWrittenUserIds(data),
			);

			refuseNonBooleanPrimary(data);
			refuseNonBooleanVerified(data);

			// A new row is unverified unless it says so
			refuseUnverifiedVerificationRecord(data.filter((addressRow) => {
				return addressRow.verified !== true;
			}));

			const emailRows = data.map((addressRow) => {
				// A missing address is refused as an invalid one
				return { user: addressRow.user, address: addressRow.address ?? '' };
			});

			if (emailRows.length > 0) {
				refuseInvalidEmails(emailRows.map(({ address }) => address));
				await this.checkUniqueEmails(emailRows);
			}

			firstEmailRows = await this.readFirstEmailRows(
				data,
				opts.createdParentKeys ?? [],
			);
		}
		catch (error: any) {
			opts.preMutationError ??= error;
		}

		const flaggedData = data.map((sentRow) => {
			const addressRow: Partial<StoredUserEmail> = Object.fromEntries(
				Object.entries(sentRow).filter(([addressKey]) => {
					return !(MAIL_LINK_INPUT_KEYS as readonly string[]).includes(addressKey);
				}),
			);

			// 102 B: an account's first address is its primary one
			return firstEmailRows.includes(sentRow)
				? { ...addressRow, primary: true }
				: addressRow;
		});

		const writtenKeys = await super.createMany(flaggedData, opts);

		await this.writeMailLinkIdentities(
			data.flatMap((sentRow, rowIndex) => {
				const addressId = writtenKeys[rowIndex];

				// A row a filter cancelled holds a null key
				return sentRow.verified === true && !isMissingPrimaryKey(addressId)
					? [{ sentRow, addressId: addressId! }]
					: [];
			}),
			opts,
		);

		// Point 3 A: `$CURRENT_USER` filter contexts read the addresses untagged
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);

		return writtenKeys;
	}

	/** A top-level create commits its addresses with the identities proving them */
	private async createWithProofs(
		data: SentUserEmail[],
		opts: MutationOptions,
	): Promise<PrimaryKey[]> {
		const heldActionEvents: ActionEventParams[] = [];

		const writtenKeys = await transaction(
			this.knex,
			(trx) => {
				return new UserEmailsService({
					knex: trx,
					schema: this.schema,
					accountability: this.accountability,
				}).createMany(data, {
					...opts,
					bypassEmitAction: opts.bypassEmitAction
						?? ((actionEvent) => heldActionEvents.push(actionEvent)),
				});
			},
			() => {
				heldActionEvents.length = 0;
			},
		);

		// Under `emitEvents: false` only the activity rows' actions are held
		await fireNestedActionEvents(heldActionEvents);

		return writtenKeys;
	}

	/**
	 * 102 B: the created rows each account flags one of. An account flagging
	 * none is read: holding no address yet, its one row is flagged primary.
	 * 121 A: an account the same create inserted holds none, so is not read.
	 *
	 * @throws InvalidPayloadError naming an account flagging two rows, or an
	 * empty account given several rows none flagged
	 */
	private async readFirstEmailRows(
		createdRows: Partial<StoredUserEmail>[],
		createdAccountKeys: PrimaryKey[],
	): Promise<Partial<StoredUserEmail>[]> {
		// a uuid names one account in any case
		const createdAccounts = createdAccountKeys.map((accountKey) => {
			return String(accountKey).toLowerCase();
		});

		const isStoredAccount = (accountKey: string) => {
			return !createdAccounts.includes(accountKey.toLowerCase());
		};

		const rowsByAccount = new Map<string, Partial<StoredUserEmail>[]>();

		for (const createdRow of createdRows) {
			const accountKey = readWrittenUserId(createdRow.user);

			if (accountKey === undefined) {
				continue;
			}

			rowsByAccount.set(accountKey, [
				...rowsByAccount.get(accountKey) ?? [],
				createdRow,
			]);
		}

		for (const accountRows of rowsByAccount.values()) {
			refuseDoublyFlaggedPrimary(accountRows);
		}

		const flaggedStoredAccounts = [...rowsByAccount.entries()]
			.filter(([, accountRows]) => {
				return accountRows.some(({ primary }) => primary === true);
			})
			.map(([accountKey]) => accountKey)
			.filter(isStoredAccount);

		if (flaggedStoredAccounts.length > 0) {
			const flaggedHolders: { user: string }[] = await this.knex
				.distinct('user')
				.from(EMAILS_COLLECTION)
				.whereIn('user', flaggedStoredAccounts)
				.where('primary', true);

			if (flaggedHolders.length > 0) {
				throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
			}
		}

		const unflaggedAccounts = [...rowsByAccount.entries()]
			.filter(([, accountRows]) => {
				return !accountRows.some(({ primary }) => primary === true);
			})
			.map(([accountKey]) => accountKey);

		if (unflaggedAccounts.length === 0) {
			return [];
		}

		const unflaggedStoredAccounts = unflaggedAccounts.filter(isStoredAccount);

		const heldRows: { user: string }[] = unflaggedStoredAccounts.length > 0
			? await this.knex
				.distinct('user')
				.from(EMAILS_COLLECTION)
				.whereIn('user', unflaggedStoredAccounts)
			: [];

		// Postgres matches a uuid in any case and returns it lower-case
		const heldAccounts = heldRows.map(({ user }) => {
			return String(user).toLowerCase();
		});

		return unflaggedAccounts
			.filter((accountKey) => {
				return !heldAccounts.includes(accountKey.toLowerCase());
			})
			.map((accountKey) => {
				const [onlyRow, ...otherRows] = rowsByAccount.get(accountKey)!;

				if (otherRows.length > 0) {
					throw new InvalidPayloadError({ reason: UNFLAGGED_ACCOUNT_REASON });
				}

				return onlyRow!;
			});
	}

	override async updateGroups(
		groups: UpdateGroup<StoredUserEmail>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		for (const { data, keys } of groups) {
			try {
				// The api's own writes, with no accountability, move an address
				if (this.accountability !== null) {
					refuseUnpatchableEmailKeys([data]);
				}

				// An identity verifies an address, no column does
				refuseUnpatchableEmailKeys([Object.fromEntries(
					Object.entries(data).filter(([addressKey]) => {
						return (MAIL_LINK_INPUT_KEYS as readonly string[]).includes(addressKey);
					}),
				)]);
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

		const writtenKeys = await super.updateGroups(groups, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the addresses untagged
		if (groups.some(({ data }) => {
			return Object.keys(data).some((addressKey) => {
				return FLUSHING_EMAIL_KEYS.includes(addressKey);
			});
		})) {
			await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		}

		return writtenKeys;
	}

	/**
	 * 90, 91 A': an address an admin sends verified gets the mail-link
	 * identity proving it, recording when and by whom unless it sends them.
	 */
	private async writeMailLinkIdentities(
		verifiedSentRows: { sentRow: SentUserEmail; addressId: PrimaryKey }[],
		opts: MutationOptions,
	): Promise<void> {
		if (verifiedSentRows.length === 0) {
			return;
		}

		const addressRows: Pick<StoredUserEmail, 'id' | 'user' | 'address'>[]
			= await this.knex
				.select('id', 'user', 'address')
				.from(EMAILS_COLLECTION)
				.whereIn('id', verifiedSentRows.map(({ addressId }) => addressId));

		const identitiesService = systemIdentitiesService({
			knex: this.knex,
			schema: this.schema,
		});

		for (const { sentRow, addressId } of verifiedSentRows) {
			const addressRow = addressRows.find(({ id }) => {
				return id === String(addressId).toLowerCase();
			})!;

			const mailLinkIdentityId = await identitiesService.createOne({
				user: addressRow.user,
				kind: MAIL_LINK_IDENTITY_KIND,
				value: addressRow.address.toLowerCase(),
				email: addressRow.id,
				user_verified: sentRow.user_verified === undefined
					? this.accountability?.user ?? null
					: sentRow.user_verified as string | null,
			}, pick(opts, ['autoPurgeCache', 'bypassEmitAction', 'emitEvents']));

			// `date_created` is stamped on create, an import keeps its own date
			if (sentRow.date_verified !== undefined
				&& sentRow.date_verified !== null) {
				await this.knex
					.update({ date_created: sentRow.date_verified })
					.from(IDENTITIES_COLLECTION)
					.where('id', mailLinkIdentityId);
			}
		}
	}

	/**
	 * Rule 17 A: an address flagged primary unflags the account's other ones,
	 * in the update's transaction, whoever writes it: the partial unique index
	 * holds one primary per account. 82 A': a flagged address is verified,
	 * unless its account holds none, then it is the account's oldest.
	 */
	protected override async validateGroupsToUpdate(
		groups: UpdateGroup<StoredUserEmail>[],
		trx: Knex,
	): Promise<void> {
		const flaggedKeys = groups
			.filter(({ data }) => data.primary === true)
			.flatMap(({ keys }) => keys);

		// 101 A, 102 B: the api's own writes unflag the rows a flagged one replaces
		const unflaggedKeys = this.accountability === null
			? []
			: groups
				.filter(({ data }) => data.primary === false)
				.flatMap(({ keys }) => keys);

		if (flaggedKeys.length === 0 && unflaggedKeys.length === 0) {
			return;
		}

		type AccountRow = Pick<StoredUserEmail, 'id' | 'user' | 'primary'> & {
			proven: boolean | number;
		};

		const accountRows: AccountRow[] = await trx
			.select(
				'id',
				'user',
				'primary',
				trx.raw('EXISTS ? AS ??', [selectAddressProofs(trx), 'proven']),
			)
			.from(EMAILS_COLLECTION)
			.whereIn(
				'user',
				trx.select('user').from(EMAILS_COLLECTION)
					.whereIn('id', [...flaggedKeys, ...unflaggedKeys]),
			)
			.orderBy([
				{ column: 'date_created', order: 'asc' },
				{ column: 'id', order: 'asc' },
			]);

		const flaggedIds = flaggedKeys.map(String);

		const flaggedAccounts = accountRows
			.filter((accountRow) => flaggedIds.includes(String(accountRow.id)))
			.map(({ user }) => user);

		if (new Set(flaggedAccounts).size < flaggedAccounts.length) {
			throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		}

		// An account flagging another row in the same write hands its flag over
		const unreplacedRows = accountRows.filter((accountRow) => {
			return !flaggedAccounts.includes(accountRow.user);
		});

		refusePrimaryUnflag(unreplacedRows, unflaggedKeys.map((unflaggedKey) => {
			return { id: String(unflaggedKey), primary: false };
		}));

		for (const flaggedRow of accountRows) {
			if (!flaggedIds.includes(String(flaggedRow.id)) || flaggedRow.proven) {
				continue;
			}

			const ownRows = accountRows.filter((accountRow) => {
				return accountRow.user === flaggedRow.user;
			});

			const holdsVerified = ownRows.some((accountRow) => accountRow.proven);

			if (holdsVerified || ownRows[0] !== flaggedRow) {
				throw new InvalidPayloadError({
					reason: `The address ${JSON.stringify(flaggedRow.id)} is not verified`,
				});
			}
		}

		const otherPrimaryRows = accountRows.filter((accountRow) => {
			return accountRow.primary
				&& flaggedAccounts.includes(accountRow.user)
				&& !flaggedIds.includes(String(accountRow.id));
		});

		if (otherPrimaryRows.length === 0) {
			return;
		}

		// Through the service: a flow on the addresses' update sees each row
		// that loses its flag
		await new UserEmailsService({
			knex: trx,
			schema: this.schema,
			accountability: null,
		}).updateMany(otherPrimaryRows.map(({ id }) => id), { primary: false });
	}

	override async deleteMany(
		keys: PrimaryKey[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		const writtenKeys = await super.deleteMany(keys, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the addresses untagged
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);

		return writtenKeys;
	}

	/**
	 * Point 6 C: an address's `primary` is written, never the address. The
	 * account's other one flagged `primary` loses the flag.
	 *
	 * @throws ForbiddenError when the address isn't the account's
	 * @throws InvalidPayloadError on any key but `primary`, or unflagging the
	 * account's primary address (101 A)
	 */
	async updateAccountEmail(
		userId: string,
		emailId: string,
		data: Partial<StoredUserEmail>,
	): Promise<void> {
		refuseUnpatchableEmailKeys([data]);

		await transaction(this.knex, async (trx) => {
			const accountRows = await this.lockAccountEmail(trx, userId, emailId);

			if (data.primary === undefined) {
				return;
			}

			refusePrimaryUnflag(accountRows, [{ ...data, id: emailId }]);

			// Rule 17 A: the service unflags the account's other addresses
			await systemEmailsService({ knex: trx, schema: this.schema })
				.updateOne(emailId, { primary: data.primary });
		});
	}

	/**
	 * @throws ReauthenticationRequiredError
	 * @throws ForbiddenError when the address isn't the account's
	 * @throws InvalidPayloadError when it is its last or primary address
	 */
	async removeAccountEmail(userId: string, emailId: string): Promise<void> {
		await refuseStaleReauthentication(this.knex, this.accountability, [userId]);

		await transaction(this.knex, async (trx) => {
			await this.lockAccountEmail(trx, userId, emailId);

			await systemEmailsService({ knex: trx, schema: this.schema })
				.deleteOne(emailId);
		});
	}

	/**
	 * Locks the account's addresses in the transaction, so two writes of them
	 * run one after the other.
	 *
	 * @throws ForbiddenError when the address isn't the account's
	 */
	private async lockAccountEmail(
		trx: Knex,
		userId: string,
		emailId: string,
	): Promise<Pick<StoredUserEmail, 'id' | 'user' | 'primary'>[]> {
		// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent writes of one
		// account's addresses both read the rows before either writes
		const accountRows: Pick<StoredUserEmail, 'id' | 'user' | 'primary'>[]
			= await trx
				.select('id', 'user', 'primary')
				.from(EMAILS_COLLECTION)
				.where('user', userId)
				.forUpdate();

		// Postgres returns a uuid lower-case
		const lowerId = emailId.toLowerCase();

		if (!accountRows.some(({ id }) => id === lowerId)) {
			throw new ForbiddenError({
				reason: `The address ${JSON.stringify(emailId)} isn't one of the`
					+ ' account\'s',
			});
		}

		return accountRows;
	}

	/**
	 * Point 6 A: an account keeps at least one address, 101 A its primary
	 * one. Rule 14 A: its rows are locked in the delete's transaction, so of
	 * two deletes of an account's last two addresses, the one committing
	 * second is refused.
	 *
	 * @throws InvalidPayloadError naming the account's last or primary address
	 */
	protected override async validateKeysToDelete(
		keys: PrimaryKey[],
		_opts: MutationOptions,
		trx: Knex,
	): Promise<void> {
		// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent deletes of one
		// account's addresses both read the rows before either deletes
		type AccountRow = Pick<
			StoredUserEmail,
			'id' | 'user' | 'primary' | 'address'
		>;

		const accountRows: AccountRow[]
			= await trx
				.select('id', 'user', 'primary', 'address')
				.from(EMAILS_COLLECTION)
				.whereIn(
					'user',
					trx.select('user').from(EMAILS_COLLECTION)
						.whereIn('id', keys),
				)
				.forUpdate();

		// Postgres matches a uuid key in any case and returns it lower-case
		const deletedIds = keys.map((key) => String(key).toLowerCase());

		// 189 A: `/items` removes an own address as `/users/me` would
		await refuseStaleReauthentication(
			trx,
			this.accountability,
			accountRows
				.filter((accountRow) => deletedIds.includes(accountRow.id))
				.map(({ user }) => user),
		);

		const lastRow = accountRows.find((accountRow) => {
			return deletedIds.includes(accountRow.id)
				&& accountRows.every((keptRow) => {
					return keptRow.user !== accountRow.user
						|| deletedIds.includes(keptRow.id);
				});
		});

		if (lastRow !== undefined) {
			throw new InvalidPayloadError({
				reason: `The address ${JSON.stringify(lastRow.id)} is the account's`
					+ ' last address',
			});
		}

		const deletedPrimaryRow = accountRows.find((accountRow) => {
			return accountRow.primary && deletedIds.includes(accountRow.id);
		});

		if (deletedPrimaryRow !== undefined) {
			throw new InvalidPayloadError({
				reason: `The address ${JSON.stringify(deletedPrimaryRow.id)} is the`
					+ ' account\'s primary address: flag another one primary first',
			});
		}

		// The proof of an address leaves with it; an SSO identity stays a login
		await systemIdentitiesService({ knex: trx, schema: this.schema })
			.deleteByQuery({
				filter: {
					email: { _in: deletedIds },
					kind: { _eq: MAIL_LINK_IDENTITY_KIND },
				},
				// A left one would hold its address's unique (kind, value)
				limit: -1,
			});

		// 180.2 A: a link mailed before the removal tells it
		await recordAuthEvents(
			{ knex: trx, schema: this.schema },
			accountRows
				.filter((accountRow) => deletedIds.includes(accountRow.id))
				.map((accountRow) => {
					return {
						event: 'address_remove',
						address: accountRow.address,
						from_user: accountRow.user,
					};
				}),
		);
	}
}

/**
 * Null accountability: an address write the account's owner asked through its
 * own endpoints, checked there, writes no revision.
 */
export function systemEmailsService(context: {
	knex: Knex;
	schema: AbstractServiceOptions['schema'];
}): UserEmailsService {
	return new UserEmailsService({
		knex: context.knex,
		schema: context.schema,
		accountability: null,
	});
}
