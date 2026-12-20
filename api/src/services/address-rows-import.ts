import { InvalidPayloadError } from '@directus/errors';
import type { Item, MutationOptions, PrimaryKey } from '@directus/types';
import { readWrittenUserId } from '../auth/utils/reauthentication.js';
import {
	EMAILS_COLLECTION,
	type StoredUserEmail,
} from '../auth/utils/user-emails.js';
import { isValidUuid } from '../utils/is-valid-uuid.js';
import { chunk, omit } from '../utils/lodash-es-used.js';
import { isSameKey } from '../utils/nested-row-changes.js';
import type { ItemsService } from './items.js';
import {
	DOUBLY_FLAGGED_REASON,
	refuseContactUnflag,
	systemEmailsService,
} from './user-emails.js';

// Keys per read, well under Postgres' 65535 bind parameters
const UNFLAGGED_READ_CHUNK_SIZE = 10_000;

export type ContactRow = Pick<StoredUserEmail, 'id' | 'user' | 'contact'>;

/**
 * 319 A: the address rows of one imported file, in any order. The row flagged
 * `contact` takes the flag from the account's other address, which
 * `UserEmailsService` refuses to any other create.
 *
 * `[{ id: 'home', contact: false }, { id: 'work', contact: true }]` on an empty
 * account → `home` flagged as its first address, then `work` alone
 */
export class AddressRowsImport {
	/** The address the file flags for each account */
	private readonly flaggedKeys = new Map<string, PrimaryKey>();

	/**
	 * The new and the contact addresses the file last says `contact: false` of:
	 * none is left contact once the file is read (334 B)
	 */
	private readonly unflaggedKeys = new Set<PrimaryKey>();

	constructor(protected readonly service: ItemsService) {}

	async upsertOne(
		addressRow: Partial<Item>,
		opts: MutationOptions,
	): Promise<PrimaryKey> {
		const storedRow = await this.readStoredRow(addressRow['id']);

		if (addressRow['contact'] === false
			&& (storedRow === undefined || storedRow.contact)) {
			const unflaggedKey = await this.service.upsertOne(
				storedRow
					? omit(addressRow, 'contact')
					: addressRow,
				opts,
			);

			this.unflaggedKeys.add(unflaggedKey);

			return unflaggedKey;
		}

		const accountKey = (storedRow?.user ?? readWrittenUserId(addressRow['user']))
			?.toLowerCase();

		if (addressRow['contact'] !== true || accountKey === undefined) {
			return await this.service.upsertOne(addressRow, opts);
		}

		const flaggedKey = this.flaggedKeys.get(accountKey);

		// The flag of an account's first address is not the file's
		if (flaggedKey !== undefined && !isSameKey(flaggedKey, addressRow['id'])) {
			throw new InvalidPayloadError({ reason: DOUBLY_FLAGGED_REASON });
		}

		// The update of a stored row moves the flag itself
		if (storedRow === undefined) {
			await this.unflagContact(accountKey, opts);
		}

		const writtenKey = await this.service.upsertOne(addressRow, opts);

		this.flaggedKeys.set(accountKey, writtenKey);
		this.unflaggedKeys.delete(writtenKey);

		return writtenKey;
	}

	/**
	 * Once every row is written.
	 *
	 * @throws InvalidPayloadError naming a contact address the file unflags for
	 * no other one (101 A, 334 B)
	 */
	async refuseUnreplacedContacts(): Promise<void> {
		const keyChunks = chunk([...this.unflaggedKeys], UNFLAGGED_READ_CHUNK_SIZE);

		for (const keyChunk of keyChunks) {
			const storedRows: ContactRow[] = await this.service.knex
				.select('id', 'user', 'contact')
				.from(EMAILS_COLLECTION)
				.whereIn('id', keyChunk);

			refuseContactUnflag(storedRows, storedRows.map(({ id }) => {
				return { id, contact: false };
			}));
		}
	}

	protected async readStoredRow(
		addressId: unknown,
	): Promise<ContactRow | undefined> {
		// Postgres fails on an id that is no uuid
		if (!isValidUuid(String(addressId))) {
			return undefined;
		}

		return await this.service.knex
			.select('id', 'user', 'contact')
			.from(EMAILS_COLLECTION)
			.where('id', String(addressId))
			.first();
	}

	protected async unflagContact(
		accountKey: string,
		{ bypassEmitAction }: MutationOptions,
	): Promise<void> {
		// Postgres fails on an id that is no uuid
		if (!isValidUuid(accountKey)) {
			return;
		}

		const contactRows: Pick<StoredUserEmail, 'id'>[] = await this.service.knex
			.select('id')
			.from(EMAILS_COLLECTION)
			.where({ user: accountKey, contact: true });

		if (contactRows.length === 0) {
			return;
		}

		await systemEmailsService({
			knex: this.service.knex,
			schema: this.service.schema,
		}).updateMany(
			contactRows.map(({ id }) => id),
			{ contact: false },
			{ bypassEmitAction },
		);
	}
}
