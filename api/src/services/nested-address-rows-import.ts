import type { Item, MutationOptions, PrimaryKey } from '@directus/types';
import { getRelation } from '@directus/utils';
import { EMAILS_COLLECTION } from '../auth/utils/stored-user-emails.js';
import { isValidUuid } from '../utils/is-valid-uuid.js';
import { chunk, isNil, isPlainObject } from '../utils/lodash-es-used.js';
import { readRelationKey } from '../utils/nested-row-changes.js';
import { AddressRowsImport, type ContactRow } from './address-rows-import.js';
import { refuseContactUnflag } from './user-emails.js';

// Two bind parameters per address, well under Postgres' 65535
const UNFLAGGED_READ_CHUNK_SIZE = 10_000;

type AddressList = {
	accountKey: string | undefined;
	addressRows: Partial<Item>[];
};

/** What the file last says of one address */
type SentAddress = { isUnflagged: boolean };

/**
 * 334 B, 319 A for the address rows nested in the imported ones, at any depth:
 * `[{ id: 'ada', emails: [{ id: 'home', contact: false }] }]` is refused, unless
 * a later row of the file flags an address of `ada`
 */
export class NestedAddressRowsImport extends AddressRowsImport {
	/** By id and by lower-case address, a row may send either alone */
	private readonly sentAddresses = new Map<string, SentAddress>();

	override async upsertOne(
		importedRow: Partial<Item>,
		opts: MutationOptions,
	): Promise<PrimaryKey> {
		const addressLists = this.listAddresses(this.service.collection, importedRow);

		for (const { accountKey, addressRows } of addressLists) {
			addressRows.forEach((addressRow) => this.noteAddress(addressRow));

			const flaggedRow = addressRows.find(({ contact }) => contact === true);

			if (flaggedRow === undefined) {
				// A later row may flag another address: checked once the file is read
				for (const addressRow of addressRows) {
					if (addressRow['contact'] === false && !isNil(addressRow['id'])) {
						delete addressRow['contact'];
					}
				}
			}
			else if (accountKey !== undefined
				&& await this.readStoredRow(flaggedRow['id']) === undefined) {
				await this.unflagContact(accountKey, opts);
			}
		}

		return await this.service.upsertOne(importedRow, opts);
	}

	override async refuseUnreplacedContacts(): Promise<void> {
		const unflaggedNames = [...this.sentAddresses.entries()]
			.filter(([, { isUnflagged }]) => isUnflagged)
			.map(([addressName]) => addressName);

		for (const nameChunk of chunk(unflaggedNames, UNFLAGGED_READ_CHUNK_SIZE)) {
			const contactRows: ContactRow[] = await this.service.knex
				.select('id', 'user', 'contact')
				.from(EMAILS_COLLECTION)
				.where('contact', true)
				.where((nameQuery) => {
					nameQuery
						// Postgres fails on an id that is no uuid
						.whereIn('id', nameChunk.filter(isValidUuid))
						.orWhereRaw(
							`LOWER(??) IN (${nameChunk.map(() => '?')})`,
							['address', ...nameChunk],
						);
				});

			refuseContactUnflag(contactRows, contactRows.map(({ id }) => {
				return { id, contact: false };
			}));
		}
	}

	private noteAddress({ id, address, contact }: Partial<Item>): void {
		// A contact that is no boolean is refused when it is written
		if (typeof contact !== 'boolean') {
			return;
		}

		const addressNames = [id, address]
			.filter((addressName) => !isNil(addressName))
			.map((addressName) => String(addressName).toLowerCase());

		const sentAddress = addressNames
			.map((addressName) => this.sentAddresses.get(addressName))
			.find((knownAddress) => knownAddress !== undefined)
			?? { isUnflagged: false };

		sentAddress.isUnflagged = !contact;

		for (const addressName of addressNames) {
			this.sentAddresses.set(addressName, sentAddress);
		}
	}

	/** The address rows `itemRow` nests, themselves and not copies */
	private listAddresses(
		collection: string,
		itemRow: Partial<Item>,
	): AddressList[] {
		return Object.entries(itemRow).flatMap(([fieldName, nestedValue]) => {
			const nestedRelation = nestedValue !== null && typeof nestedValue === 'object'
				? getRelation(this.service.schema.relations, collection, fieldName)
				: undefined;

			if (!nestedRelation) {
				return [];
			}

			// The other side is a many to one, or a many to any
			const listsRows = nestedRelation.related_collection === collection
				&& nestedRelation.meta?.one_field === fieldName;

			const nestedCollection = listsRows
				? nestedRelation.collection
				: nestedRelation.related_collection
					?? itemRow[nestedRelation.meta?.one_collection_field ?? ''];

			const alteredRows = listsRows && !Array.isArray(nestedValue)
				? [nestedValue['create'], nestedValue['update']].flat()
				: [nestedValue].flat();

			const nestedRows: Partial<Item>[] = alteredRows.filter(isPlainObject);

			const addressLists = nestedRows.flatMap((nestedRow) => {
				return this.listAddresses(nestedCollection, nestedRow);
			});

			if (nestedCollection !== EMAILS_COLLECTION) {
				return addressLists;
			}

			const accountKey = listsRows
				? itemRow['id']
				: readRelationKey(nestedRows[0]?.['user']);

			return [{ accountKey, addressRows: nestedRows }, ...addressLists];
		});
	}
}
