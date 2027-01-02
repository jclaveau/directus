import {
	createError,
	ErrorCode,
	ForbiddenError,
	InvalidPayloadError,
	RecordNotUniqueError,
} from '@directus/errors';
import type {
	AbstractServiceOptions,
	Item,
	MutationOptions,
	PrimaryKey,
	UpdateGroup,
} from '@directus/types';
import { FailedValidationError } from '@directus/validation';
import Joi from 'joi';
import type { Knex } from 'knex';
import {
	readWrittenUserIds,
	refuseStaleReauthentication,
} from '../auth/utils/reauthentication.js';
import {
	EMAILS_COLLECTION,
	selectAddressProofs,
	type StoredUserEmail,
} from '../auth/utils/stored-user-emails.js';
import { IDENTITIES_COLLECTION } from '../auth/utils/stored-user-identities.js';
import {
	flushResponseCacheAfterCommit,
} from '../utils/clear-caches-after-commit.js';
import {
	createInTransaction,
	isDatedRow,
	writeCreationDates,
} from '../utils/dated-creates.js';
import { isMissingPrimaryKey } from '../utils/is-primary-key.js';
import { isValidUuid } from '../utils/is-valid-uuid.js';
import { isEmpty, omit } from '../utils/lodash-es-used.js';
import {
	isSameKey,
	pickChangedValues,
	readChangedValues,
	readRelationKey,
	readSentRows,
} from '../utils/nested-row-changes.js';
import {
	transactionEmittingActions,
} from '../utils/transaction-emitting-actions.js';
import { validateUserKeys } from '../utils/validate-keys.js';
import { type AuthEventRequester, recordAuthEvents } from './auth-events.js';
import { ItemsService } from './items.js';
import { holdsSecondFactor } from './tfa.js';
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

/** 153 A: which refusal `userId`, adding the address of `heldRow`, gets */
export function createAddressVerifiedError(
	heldRow: Pick<StoredUserEmail, 'user'>,
	userId: string | undefined,
	address: string,
): Error {
	const HeldEmailError = heldRow.user === userId
		? AddressVerifiedOnThisAccountError
		: AddressVerifiedOnOtherAccountError;

	return new HeldEmailError({
		collection: EMAILS_COLLECTION,
		field: 'address',
		value: address,
	});
}

/**
 * Point 1 B: an account's first address first, the one flagged `contact`,
 * else the oldest, the smaller id on a tie; `findContactEmail` of
 * `@directus/utils` orders addresses read in memory the same way.
 */
const FIRST_EMAIL_ORDER: { column: string; order: 'asc' | 'desc' }[] = [
	{ column: 'contact', order: 'desc' },
	{ column: 'date_created', order: 'asc' },
	{ column: 'id', order: 'asc' },
];

/** The only key of an address its owner writes after it is added */
const PATCHABLE_EMAIL_KEYS = ['contact'];

/** Rule 15 B: the keys a write changes the account's addresses by */
const FLUSHING_EMAIL_KEYS = ['address', 'contact', 'user'];

/** 79 B, 88 A': the user is the aggregate of its addresses */
export const EMAIL_WRITE_FLOWS_REASON = 'Only the register, login and'
	+ ' invite flows write an address';

/** Point 6 C: a nested or direct address update writes `contact` only */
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

	refuseNonBooleanContact(addressRows);
}

/** Point 18 A: Directus casts no type on write, a string "false" is truthy */
export function refuseNonBooleanContact(
	addressRows: Partial<StoredUserEmail>[],
): void {
	const castedRow = addressRows.find((addressRow) => {
		return addressRow.contact !== undefined
			&& typeof addressRow.contact !== 'boolean';
	});

	if (castedRow !== undefined) {
		throw new InvalidPayloadError({ reason: '"contact" must be a boolean' });
	}
}

/**
 * 101 A: an account holding addresses keeps one flagged contact; flagging
 * another address contact unflags it.
 *
 * @throws InvalidPayloadError naming the contact address a row unflags
 */
export function refuseContactUnflag(
	storedRows: Pick<StoredUserEmail, 'id' | 'contact'>[],
	updatedRows: Partial<StoredUserEmail>[],
): void {
	const unflaggedRow = storedRows.find((storedRow) => {
		return storedRow.contact && updatedRows.some((updatedRow) => {
			return String(updatedRow.id).toLowerCase()
				=== String(storedRow.id).toLowerCase()
				&& updatedRow.contact === false;
		});
	});

	if (unflaggedRow !== undefined) {
		throw new InvalidPayloadError({
			reason: `The address ${JSON.stringify(unflaggedRow.id)} is the account's`
				+ ' contact address: flag another one contact instead',
		});
	}
}

/** 102 B: an account holding several addresses flags one of them */
export const UNFLAGGED_ACCOUNT_REASON = 'An account with several addresses'
	+ ' flags one of them "contact"';

/** 102 B: an account flags one address contact, never two */
export const DOUBLY_FLAGGED_REASON = 'An account flags only one of its'
	+ ' addresses "contact"';

/** 102 B: the address rows of one account flag at most one contact */
export function refuseDoublyFlaggedContact(
	accountRows: Partial<StoredUserEmail>[],
): void {
	const flaggedRows = accountRows.filter(({ contact }) => contact === true);

	if (flaggedRows.length > 1) {
		throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
	}
}

const VERIFICATION_KEYS = ['verified', 'date_verified', 'user_verified'];

/** 246 A: no column holds them, an import writes the mail-link identity */
export function refuseVerificationKeys(addressRows: object[]): void {
	if (addressRows.some((addressRow) => {
		return VERIFICATION_KEYS.some((addressKey) => addressKey in addressRow);
	})) {
		throw new InvalidPayloadError({
			reason: 'An identity verifies an address: send its "mail-link"'
				+ ' identity instead',
		});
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
 * `directus_user_emails` through this service. A flow's item operations write
 * through a plain `ItemsService` and skip them (#651).
 */
export class UserEmailsService extends ItemsService<StoredUserEmail> {
	/** 302 B: who the auth events of this service's writes name */
	private readonly requester: AuthEventRequester;

	constructor(
		options: AbstractServiceOptions & { requester?: AuthEventRequester },
	) {
		super(EMAILS_COLLECTION, options);

		this.requester = options.requester ?? {
			user: this.accountability?.user ?? null,
			ip: this.accountability?.ip ?? null,
		};
	}

	/** Point 8 A: the address an account is shown by, verified or not */
	async readContactAddress(userId: string): Promise<string | null> {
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

		const duplicateAddresses = loweredAddresses.filter((value, index, array) => {
			return array.indexOf(value) !== index;
		});

		if (duplicateAddresses.length) {
			throw new RecordNotUniqueError({
				collection: EMAILS_COLLECTION,
				field: 'address',
				value: JSON.stringify(duplicateAddresses),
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

			const addingUser = readRelationKey(addingRow?.user);

			throw createAddressVerifiedError(heldRow, addingUser, heldRow.address);
		}
	}

	override async createMany(
		data: Partial<StoredUserEmail>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		// Stamped by any other writer: only an import knows an earlier date
		const keepsDate = (addressRow: Partial<StoredUserEmail>) => {
			return isDatedRow(addressRow) && this.accountability?.admin === true;
		};

		// An address and the event telling it are written together, or neither is
		if (!this.knex.isTransaction) {
			return await createInTransaction(this.knex, opts, (trx, trxOpts) => {
				return new UserEmailsService({
					knex: trx,
					schema: this.schema,
					accountability: this.accountability,
					requester: this.requester,
				}).createMany(data, trxOpts);
			});
		}

		let firstEmailRows: Partial<StoredUserEmail>[] = [];

		try {
			// 79 B, 88 A': a non-admin's grant never writes an address, nested or not
			if (this.accountability !== null
				&& this.accountability.admin !== true) {
				throw new InvalidPayloadError({ reason: EMAIL_WRITE_FLOWS_REASON });
			}

			validateUserKeys(this.schema, data);

			// 189 A: `/items` adds an own address as `/users/me` would
			await refuseStaleReauthentication(
				this.knex,
				this.accountability,
				readWrittenUserIds(data),
			);

			refuseNonBooleanContact(data);
			refuseVerificationKeys(data);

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

		const flaggedData = data.map((addressRow) => {
			// 102 B: an account's first address is its contact one
			return firstEmailRows.includes(addressRow)
				? { ...addressRow, contact: true }
				: addressRow;
		});

		const writtenKeys = await super.createMany(flaggedData, opts);

		await writeCreationDates(
			this.knex,
			EMAILS_COLLECTION,
			flaggedData,
			writtenKeys,
			keepsDate,
		);

		await this.recordAddedAddresses(
			flaggedData,
			writtenKeys,
			opts,
		);

		// Point 3 A: `$CURRENT_USER` filter contexts read the addresses untagged
		await flushResponseCacheAfterCommit(this.knex, this.cache, opts);

		return writtenKeys;
	}

	/**
	 * 302 B: the addresses added to an account that exists already. The creation
	 * of an account tells its first ones.
	 */
	private async recordAddedAddresses(
		createdRows: Partial<StoredUserEmail>[],
		writtenKeys: PrimaryKey[],
		{ createdParentKeys = [], bypassEmitAction }: MutationOptions,
	): Promise<void> {
		const addedRows = createdRows.filter((createdRow, rowIndex) => {
			// A row a filter cancelled holds a null key
			return !isMissingPrimaryKey(writtenKeys[rowIndex])
				&& !createdParentKeys.some((accountKey) => {
					return isSameKey(accountKey, readRelationKey(createdRow.user));
				});
		});

		await recordAuthEvents(
			{
				knex: this.knex,
				schema: this.schema,
				requester: this.requester,
				bypassEmitAction,
			},
			addedRows.map((addedRow) => {
				return {
					event: 'address_add',
					address: addedRow.address!,
					to_user: readRelationKey(addedRow.user) ?? null,
				};
			}),
		);
	}

	/**
	 * 102 B: the created rows each account flags one of. An account flagging
	 * none is read: holding no address yet, its one row is flagged contact.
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
			const accountKey = readRelationKey(createdRow.user);

			if (accountKey === undefined) {
				continue;
			}

			rowsByAccount.set(accountKey, [
				...rowsByAccount.get(accountKey) ?? [],
				createdRow,
			]);
		}

		for (const accountRows of rowsByAccount.values()) {
			refuseDoublyFlaggedContact(accountRows);
		}

		const flaggedStoredAccounts = [...rowsByAccount.entries()]
			.filter(([, accountRows]) => {
				return accountRows.some(({ contact }) => contact === true);
			})
			.map(([accountKey]) => accountKey)
			.filter(isStoredAccount);

		if (flaggedStoredAccounts.length > 0) {
			const flaggedHolders: { user: string }[] = await this.knex
				.distinct('user')
				.from(EMAILS_COLLECTION)
				.whereIn('user', flaggedStoredAccounts)
				.where('contact', true);

			if (flaggedHolders.length > 0) {
				throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
			}
		}

		const unflaggedAccounts = [...rowsByAccount.entries()]
			.filter(([, accountRows]) => {
				return !accountRows.some(({ contact }) => contact === true);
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

	/**
	 * 247 C: what an admin's update changes. An export lists the address's
	 * identities too, left out when they are the stored ones.
	 */
	private async readChangedData(
		keys: PrimaryKey[],
		data: Partial<StoredUserEmail>,
	): Promise<Partial<StoredUserEmail>> {
		if (this.accountability?.admin !== true
			|| Object.keys(data).every((addressKey) => {
				return addressKey === 'id' || PATCHABLE_EMAIL_KEYS.includes(addressKey);
			})) {
			return data;
		}

		const changedData: Partial<Item> = await readChangedValues(
			this,
			EMAILS_COLLECTION,
			keys,
			data,
		);

		const sentIdentities = Array.isArray(changedData['identities'])
			? readSentRows(changedData['identities'])
			: null;

		// Postgres fails on an id that is no uuid
		if (sentIdentities === null
			|| keys.length > 1
			|| !isValidUuid(String(keys[0]))) {
			return changedData;
		}

		const storedIdentities: Partial<Item>[] = await this.knex
			.select('*')
			.from(IDENTITIES_COLLECTION)
			.where('email', keys[0]!);

		const isUnchanged = sentIdentities.length === storedIdentities.length
			&& storedIdentities.every((storedRow) => {
				return sentIdentities.some(({ row }) => {
					return isSameKey(row['id'], storedRow['id']) && isEmpty(
						pickChangedValues(
							this.schema,
							IDENTITIES_COLLECTION,
							storedRow,
							row,
						),
					);
				});
			});

		return isUnchanged
			? omit(changedData, 'identities')
			: changedData;
	}

	override async updateGroups(
		groups: UpdateGroup<StoredUserEmail>[],
		opts: MutationOptions = {},
	): Promise<PrimaryKey[]> {
		const changedGroups = [...groups];

		for (const [groupIndex, { data: sentData, keys }] of groups.entries()) {
			try {
				const changedData = await this.readChangedData(keys, sentData);

				changedGroups[groupIndex] = { keys, data: changedData };

				// The api's own writes, with no accountability, move an address
				if (this.accountability !== null) {
					refuseUnpatchableEmailKeys([changedData]);
				}

				// An identity verifies an address, no column does
				refuseUnpatchableEmailKeys([Object.fromEntries(
					Object.entries(changedData).filter(([addressKey]) => {
						return VERIFICATION_KEYS.includes(addressKey);
					}),
				)]);
			}
			catch (error: any) {
				opts.preMutationErrorsByKey ??= new Map();

				for (const emailKey of keys) {
					if (!opts.preMutationErrorsByKey.has(String(emailKey))) {
						opts.preMutationErrorsByKey.set(String(emailKey), error);
					}
				}
			}
		}

		const writtenKeys = await super.updateGroups(changedGroups, opts);

		// Point 3 A: `$CURRENT_USER` filter contexts read the addresses untagged
		if (changedGroups.some(({ data }) => {
			return Object.keys(data).some((addressKey) => {
				return FLUSHING_EMAIL_KEYS.includes(addressKey);
			});
		})) {
			await flushResponseCacheAfterCommit(this.knex, this.cache, opts);
		}

		return writtenKeys;
	}

	/**
	 * Rule 17 A: an address flagged contact unflags the account's other ones,
	 * in the update's transaction, whoever writes it: the partial unique index
	 * holds one contact per account. 82 A': a flagged address is verified,
	 * unless its account holds none, then it is the account's oldest; 332 A: an
	 * account with a second factor has no such exception. 460 A: a move of the
	 * session's own contact takes a recent proof, as its update does (455 A).
	 */
	protected override async validateGroupsToUpdate(
		groups: UpdateGroup<StoredUserEmail>[],
		trx: Knex,
		{ bypassEmitAction }: MutationOptions,
	): Promise<void> {
		const flaggedKeys = groups
			.filter(({ data }) => data.contact === true)
			.flatMap(({ keys }) => keys);

		// 101 A, 102 B: the api's own writes unflag the rows a flagged one replaces
		const unflaggedKeys = this.accountability === null
			? []
			: groups
				.filter(({ data }) => data.contact === false)
				.flatMap(({ keys }) => keys);

		if (flaggedKeys.length === 0 && unflaggedKeys.length === 0) {
			return;
		}

		type AccountRow = Pick<StoredUserEmail, 'id' | 'user' | 'contact'> & {
			proven: boolean | number;
		};

		const accountRows: AccountRow[] = await trx
			.select(
				'id',
				'user',
				'contact',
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

		await refuseStaleReauthentication(
			trx,
			this.accountability,
			accountRows.map(({ user }) => user),
		);

		// Postgres reads a uuid key whatever its case
		const flaggedIds = flaggedKeys.map((flaggedKey) => {
			return String(flaggedKey).toLowerCase();
		});

		const flaggedAccounts = accountRows
			.filter((accountRow) => flaggedIds.includes(accountRow.id.toLowerCase()))
			.map(({ user }) => user);

		if (new Set(flaggedAccounts).size < flaggedAccounts.length) {
			throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		}

		// An account flagging another row in the same write hands its flag over
		const unreplacedRows = accountRows.filter((accountRow) => {
			return !flaggedAccounts.includes(accountRow.user);
		});

		refuseContactUnflag(unreplacedRows, unflaggedKeys.map((unflaggedKey) => {
			return { id: String(unflaggedKey), contact: false };
		}));

		for (const flaggedRow of accountRows) {
			// An import writes back the flag of an unverified contact address
			if (!flaggedIds.includes(flaggedRow.id.toLowerCase())
				|| flaggedRow.proven
				|| flaggedRow.contact) {
				continue;
			}

			const ownRows = accountRows.filter((accountRow) => {
				return accountRow.user === flaggedRow.user;
			});

			const holdsVerified = ownRows.some((accountRow) => accountRow.proven);

			if (holdsVerified
				|| ownRows[0] !== flaggedRow
				|| await holdsSecondFactor(trx, flaggedRow.user)) {
				throw new InvalidPayloadError({
					reason: `The address ${JSON.stringify(flaggedRow.id)} is not verified`,
				});
			}
		}

		const otherContactRows = accountRows.filter((accountRow) => {
			return accountRow.contact
				&& flaggedAccounts.includes(accountRow.user)
				&& !flaggedIds.includes(accountRow.id.toLowerCase());
		});

		if (otherContactRows.length === 0) {
			return;
		}

		// Through the service: a flow on the addresses' update sees each row
		// that loses its flag
		await new UserEmailsService({
			knex: trx,
			schema: this.schema,
			accountability: null,
		}).updateMany(
			otherContactRows.map(({ id }) => id),
			{ contact: false },
			{ bypassEmitAction },
		);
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
	 * Point 6 C: an address's `contact` is written, never the address. The
	 * account's other one flagged `contact` loses the flag.
	 *
	 * @throws ReauthenticationRequiredError when `contact` is sent from a
	 * session that proved nothing lately (455 A)
	 * @throws ForbiddenError when the address isn't the account's
	 * @throws InvalidPayloadError on any key but `contact`, or unflagging the
	 * account's contact address (101 A)
	 */
	async updateAccountEmail(
		userId: string,
		emailId: string,
		data: Partial<StoredUserEmail>,
	): Promise<void> {
		refuseUnpatchableEmailKeys([data]);

		// 455 A: a password reset is mailed to the contact address (310 A)
		if (data.contact !== undefined) {
			await refuseStaleReauthentication(this.knex, this.accountability, [userId]);
		}

		await transactionEmittingActions(this.knex, async (trx, bypassEmitAction) => {
			const accountRows = await this.lockAccountEmail(trx, userId, emailId);

			if (data.contact === undefined) {
				return;
			}

			refuseContactUnflag(accountRows, [{ ...data, id: emailId }]);

			// Rule 17 A: the service unflags the account's other addresses
			await systemEmailsService({ knex: trx, schema: this.schema })
				.updateOne(emailId, { contact: data.contact }, {
					bypassEmitAction,
				});
		});
	}

	/**
	 * @throws ReauthenticationRequiredError
	 * @throws ForbiddenError when the address isn't the account's
	 * @throws InvalidPayloadError when it is its last or contact address
	 */
	async removeAccountEmail(userId: string, emailId: string): Promise<void> {
		await refuseStaleReauthentication(this.knex, this.accountability, [userId]);

		await transactionEmittingActions(this.knex, async (trx, bypassEmitAction) => {
			await this.lockAccountEmail(trx, userId, emailId);

			await systemEmailsService({
				knex: trx,
				schema: this.schema,
				requester: this.requester,
			}).deleteOne(emailId, {
				bypassEmitAction,
			});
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
	): Promise<Pick<StoredUserEmail, 'id' | 'user' | 'contact'>[]> {
		// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent writes of one
		// account's addresses both read the rows before either writes
		const accountRows: Pick<StoredUserEmail, 'id' | 'user' | 'contact'>[]
			= await trx
				.select('id', 'user', 'contact')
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
	 * Point 6 A: an account keeps at least one address, 101 A its contact
	 * one. Rule 14 A: its rows are locked in the delete's transaction, so of
	 * two deletes of an account's last two addresses, the one committing
	 * second is refused.
	 *
	 * @throws InvalidPayloadError naming the account's last or contact address
	 */
	protected override async validateKeysToDelete(
		keys: PrimaryKey[],
		{ bypassEmitAction }: MutationOptions,
		trx: Knex,
	): Promise<void> {
		// TODO(#610): SQLite ignores FOR UPDATE, so two concurrent deletes of one
		// account's addresses both read the rows before either deletes
		type AccountRow = Pick<
			StoredUserEmail,
			'id' | 'user' | 'contact' | 'address'
		>;

		const accountRows: AccountRow[]
			= await trx
				.select('id', 'user', 'contact', 'address')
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

		const deletedContactRow = accountRows.find((accountRow) => {
			return accountRow.contact && deletedIds.includes(accountRow.id);
		});

		if (deletedContactRow !== undefined) {
			throw new InvalidPayloadError({
				reason: `The address ${JSON.stringify(deletedContactRow.id)} is the`
					+ ' account\'s contact address: flag another one contact first',
			});
		}

		// 301 A: the logins it proved leave with it, and the sessions they opened
		await systemIdentitiesService({ knex: trx, schema: this.schema })
			.deleteByQuery(
				{
					filter: { email: { _in: deletedIds } },
					// One left would go with the address row, past the delete hooks
					limit: -1,
				},
				// The caller sent the addresses alone
				{ bypassLimits: true, bypassEmitAction },
			);

		// 180.2 A: a link mailed before the removal tells it
		await recordAuthEvents(
			{
				knex: trx,
				schema: this.schema,
				requester: this.requester,
				bypassEmitAction,
			},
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
 * own endpoints, checked there, writes no revision. `requester` is who asked,
 * for the auth events.
 */
export function systemEmailsService(context: {
	knex: Knex;
	schema: AbstractServiceOptions['schema'];
	requester?: AuthEventRequester;
}): UserEmailsService {
	return new UserEmailsService({
		knex: context.knex,
		schema: context.schema,
		accountability: null,
		...context.requester !== undefined && { requester: context.requester },
	});
}
