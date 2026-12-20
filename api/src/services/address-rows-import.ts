import { InvalidPayloadError } from '@directus/errors';
import type { Item, MutationOptions, PrimaryKey } from '@directus/types';
import { readWrittenUserId } from '../auth/utils/reauthentication.js';
import {
	EMAILS_COLLECTION,
	type StoredUserEmail,
} from '../auth/utils/user-emails.js';
import { isValidUuid } from '../utils/is-valid-uuid.js';
import { omit } from '../utils/lodash-es-used.js';
import { isSameKey } from '../utils/nested-row-changes.js';
import type { ItemsService } from './items.js';
import {
	DOUBLY_FLAGGED_REASON,
	refuseContactUnflag,
	systemEmailsService,
} from './user-emails.js';

type ContactRow = Pick<StoredUserEmail, 'id' | 'user' | 'contact'>;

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

	/** The contact addresses the file unflags, until another takes the flag */
	private readonly unflaggedIds: string[] = [];

	constructor(private readonly service: ItemsService) {}

	async upsertOne(
		addressRow: Partial<Item>,
		opts: MutationOptions,
	): Promise<PrimaryKey> {
		const storedRow = await this.readStoredRow(addressRow['id']);

		if (addressRow['contact'] === false && storedRow?.contact) {
			this.unflaggedIds.push(storedRow.id);

			return await this.service.upsertOne(omit(addressRow, 'contact'), opts);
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

		return writtenKey;
	}

	/**
	 * Once every row is written.
	 *
	 * @throws InvalidPayloadError naming a contact address the file unflags for
	 * no other one (101 A)
	 */
	async refuseUnreplacedContacts(): Promise<void> {
		if (this.unflaggedIds.length === 0) {
			return;
		}

		const storedRows: ContactRow[] = await this.service.knex
			.select('id', 'user', 'contact')
			.from(EMAILS_COLLECTION)
			.whereIn('id', this.unflaggedIds);

		refuseContactUnflag(storedRows, this.unflaggedIds.map((unflaggedId) => {
			return { id: unflaggedId, contact: false };
		}));
	}

	private async readStoredRow(addressId: unknown): Promise<ContactRow | undefined> {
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

	private async unflagContact(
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
