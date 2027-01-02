import { ForbiddenError, InvalidPayloadError } from '@directus/errors';
import type { Item, PrimaryKey, SchemaOverview } from '@directus/types';
import { findContactEmail, findPrimaryIdentifier } from '@directus/utils';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { EMAILS_COLLECTION } from '../auth/utils/stored-user-emails.js';
import { IDENTITIES_COLLECTION } from '../auth/utils/stored-user-identities.js';
import { isValidUuid } from '../utils/is-valid-uuid.js';
import { isEmpty, isNil, isPlainObject, omit } from '../utils/lodash-es-used.js';
import { refuseMaskedSecrets } from '../utils/masked-secrets.js';
import {
	isSameKey,
	isSameValue,
	pickChangedValues,
	readRelationKey,
	readSentRows,
	type SentRow,
} from '../utils/nested-row-changes.js';
import { COMPUTED_USER_FIELDS } from '../utils/computed-user-fields.js';
import { refuseDoublyFlaggedContact } from './user-emails.js';

type SettleContext = { knex: Knex; schema: SchemaOverview };

type WrittenAccount = {
	/** Undefined for a created account leaving its key to the api */
	key: PrimaryKey | undefined;
	isNew: boolean;
};

type SettledRows = {
	/** The account's rows as they are stored */
	ownRows: Partial<Item>[];
	created: Partial<Item>[];
	updated: Partial<Item>[];
	removedIds: PrimaryKey[];
};

/** Secrets an export holds null for an account without them */
const NULLABLE_SECRET_FIELDS = ['password', 'tfa_secret'];

/**
 * `emails[].identities` as identity rows naming their address, so each is
 * written once wherever the payload lists it. An address without an id is
 * given one for them to name.
 */
function hoistNestedIdentities(sentEmails: SentRow[]) {
	const hoistedIdentities: SentRow[] = [];

	/** The identity ids each address lists, its full set */
	const listedIdentities: { addressId: PrimaryKey; identityIds: unknown[] }[] = [];

	const addressRows = sentEmails.map((sentEmail): SentRow => {
		const { identities, ...addressRow } = sentEmail.row;

		const nestedRows = Array.isArray(identities)
			? readSentRows(identities)
			: null;

		// Left in the row, it is refused as any other unknown key
		if (nestedRows === null) {
			return sentEmail;
		}

		const addressId = addressRow['id'] ?? randomUUID();

		for (const { row, mustExist } of nestedRows) {
			const namedAddress = readRelationKey(row['email']);

			if (!isNil(row['email']) && !isSameKey(namedAddress, addressId)) {
				throw new InvalidPayloadError({
					reason: 'The "email" of a nested identity is the address holding it,'
						+ ` not ${JSON.stringify(row['email'])}`,
				});
			}

			hoistedIdentities.push({
				row: { ...row, email: addressId },
				mustExist,
			});
		}

		listedIdentities.push({
			addressId,
			identityIds: nestedRows.map(({ row }) => row['id']),
		});

		return { ...sentEmail, row: { ...addressRow, id: addressId } };
	});

	return { addressRows, hoistedIdentities, listedIdentities };
}

function isSameIdentity(
	leftRow: Partial<Item>,
	rightRow: Partial<Item>,
): boolean {
	if (!isNil(leftRow['id']) && !isNil(rightRow['id'])) {
		return isSameKey(leftRow['id'], rightRow['id']);
	}

	// A mail-link identity may leave its value out: it is its address's id
	const leftValue = leftRow['value'] ?? leftRow['email'];

	return !isNil(leftRow['kind'])
		&& !isNil(leftValue)
		&& leftRow['kind'] === rightRow['kind']
		&& leftValue === (rightRow['value'] ?? rightRow['email']);
}

/** An identity sent under its address and under the account is one row */
function mergeSentIdentities(
	schema: SchemaOverview,
	sentIdentities: SentRow[],
): SentRow[] {
	const { fields } = schema.collections[IDENTITIES_COLLECTION]!;
	const mergedRows: SentRow[] = [];

	for (const sentIdentity of sentIdentities) {
		const mergedRow = mergedRows.find(({ row }) => {
			return isSameIdentity(row, sentIdentity.row);
		});

		if (mergedRow === undefined) {
			mergedRows.push({ ...sentIdentity });
			continue;
		}

		const conflictingKey = Object.keys(sentIdentity.row).find((fieldName) => {
			return fieldName in mergedRow.row && !isSameValue(
				fields[fieldName],
				mergedRow.row[fieldName],
				sentIdentity.row[fieldName],
			);
		});

		if (conflictingKey !== undefined) {
			const identityName = sentIdentity.row['id'] ?? sentIdentity.row['value'];

			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(identityName)} is sent twice with`
					+ ` two ${JSON.stringify(conflictingKey)} values`,
			});
		}

		mergedRow.row = { ...sentIdentity.row, ...mergedRow.row };
		mergedRow.mustExist &&= sentIdentity.mustExist;
	}

	return mergedRows;
}

/** The rows the payload names, whoever holds them, and the account's own */
async function readStoredRows(
	knex: Knex,
	collection: string,
	sentRows: SentRow[],
	account: WrittenAccount,
): Promise<Partial<Item>[]> {
	// Postgres fails on an id that is no uuid
	const namedIds = sentRows
		.map(({ row }) => String(row['id']).toLowerCase())
		.filter(isValidUuid);

	if (namedIds.length === 0 && account.isNew) {
		return [];
	}

	const storedQuery = knex
		.select('*')
		.from(collection)
		.whereIn('id', namedIds);

	if (!account.isNew) {
		storedQuery.orWhere('user', account.key!);
	}

	return await storedQuery;
}

/**
 * A row stored nowhere is created, one the account holds is updated by what
 * changed, one of another account is refused (28 A).
 */
async function settleSentRows(
	{ knex, schema }: SettleContext,
	collection: string,
	rowName: string,
	nestedPayload: unknown,
	sentRows: SentRow[],
	account: WrittenAccount,
): Promise<SettledRows> {
	const { fields } = schema.collections[collection]!;
	const storedRows = await readStoredRows(knex, collection, sentRows, account);

	const ownRows = storedRows.filter((storedRow) => {
		return !account.isNew && isSameKey(storedRow['user'], account.key);
	});

	const createdItems: Partial<Item>[] = [];
	const updatedItems: Partial<Item>[] = [];

	for (const { row, mustExist } of sentRows) {
		const hasRowId = (storedRow: Partial<Item>) => {
			return isSameKey(storedRow['id'], row['id']);
		};

		const ownRow = ownRows.find(hasRowId);

		if (ownRow !== undefined) {
			const changedValues = pickChangedValues(schema, collection, ownRow, row);

			if (!isEmpty(changedValues)) {
				updatedItems.push({ id: row['id'], ...changedValues });
			}

			continue;
		}

		if (mustExist || storedRows.some(hasRowId)) {
			throw new ForbiddenError({
				reason: `The ${rowName} ${JSON.stringify(row['id'])} isn't one of the`
					+ ' account\'s',
			});
		}

		const { user, ...createdRow } = row;

		if (!isNil(user)
			&& !isSameValue(fields['user'], account.key, user)) {
			throw new InvalidPayloadError({
				reason: `The "user" of a nested ${rowName} is the account holding it,`
					+ ` not ${JSON.stringify(user)}`,
			});
		}

		createdItems.push(createdRow);
	}

	// A list is the account's full set, as the o2m write reads it
	const removedIds = Array.isArray(nestedPayload)
		? ownRows
			.filter((ownRow) => {
				return !sentRows.some(({ row }) => isSameKey(row['id'], ownRow['id']));
			})
			.map((ownRow) => ownRow['id'])
		: (nestedPayload as Partial<Item> | undefined)?.['delete'] ?? [];

	return { ownRows, created: createdItems, updated: updatedItems, removedIds };
}

/**
 * An address listing its identities leaves none out: that one would prove no
 * address, which no write does, unless the same payload removes it.
 */
function refuseUnlinkedIdentities(
	listedIdentities: { addressId: PrimaryKey; identityIds: unknown[] }[],
	{ ownRows, removedIds }: SettledRows,
): void {
	const unlinksIdentity = listedIdentities.some(({ addressId, identityIds }) => {
		return ownRows.some((ownRow) => {
			return isSameKey(ownRow['email'], addressId)
				&& ![...identityIds, ...removedIds].some((keptOrRemovedId) => {
					return isSameKey(keptOrRemovedId, ownRow['id']);
				});
		});
	});

	if (unlinksIdentity) {
		throw new InvalidPayloadError({
			reason: 'You can\'t change the "email" value manually',
		});
	}
}

/** 304 A: an address takes its identities with it, the payload keeps none */
function refuseIdentitiesOfRemovedAddresses(
	identityRows: SentRow[],
	storedIdentities: Partial<Item>[],
	removedAddressIds: PrimaryKey[],
): void {
	for (const { row } of identityRows) {
		const storedIdentity = storedIdentities.find((storedRow) => {
			return isSameKey(storedRow['id'], row['id']);
		});

		const addressId = readRelationKey(row['email'] ?? storedIdentity?.['email']);

		if (removedAddressIds.some((removedId) => isSameKey(removedId, addressId))) {
			const identityName = row['id'] ?? row['value'] ?? row['kind'];

			throw new InvalidPayloadError({
				reason: `The identity ${JSON.stringify(identityName)} points at the`
					+ ` address ${JSON.stringify(addressId)}, which the payload removes`,
			});
		}
	}
}

function toAlterations(
	nestedPayload: unknown,
	{ created, updated, removedIds }: SettledRows,
): Partial<Item> {
	return {
		// An unknown key of the alterations stays, to be refused
		...isPlainObject(nestedPayload)
			? omit(nestedPayload as Partial<Item>, ['create', 'update', 'delete'])
			: {},
		...created.length > 0 && { create: created },
		...updated.length > 0 && { update: updated },
		...removedIds.length > 0 && { delete: removedIds },
	};
}

/** The account's rows once the payload is written */
function listWrittenRows(
	{ ownRows, created, updated, removedIds }: SettledRows,
): Partial<Item>[] {
	const flagsContact = [...created, ...updated]
		.some(({ contact }) => contact === true);

	const keptRows = ownRows
		.filter((ownRow) => {
			return !removedIds.some((removedId) => isSameKey(removedId, ownRow['id']));
		})
		.map((ownRow) => {
			return {
				...ownRow,
				// A flagged address unflags the account's other ones
				...flagsContact && { contact: false },
				...updated.find(({ id }) => isSameKey(id, ownRow['id'])),
			};
		});

	return [
		...keptRows,
		...created.map((createdRow) => {
			return { date_created: new Date(), ...createdRow };
		}),
	];
}

/**
 * 247 C: an admin sends the rows an export holds, with their ids and columns.
 * What is stored as sent leaves the payload, so importing an export again
 * writes nothing; what changes a value stays, for the rules of a users write
 * to refuse or write it. A payload naming no row is returned as it is.
 *
 * `{ emails: [{ id: 'stored', address: 'same@x.io', identities: ['stored'] }] }`
 * → `{}`
 *
 * @throws ForbiddenError naming a row of another account, or one to update
 * that is stored nowhere
 * @throws InvalidPayloadError on rows contradicting each other, or a masked
 * secret
 */
export async function settleAccountRows(
	context: SettleContext,
	data: Partial<Item>,
	account: WrittenAccount,
): Promise<Partial<Item>> {
	const sentEmails = readSentRows(data['emails']);
	const sentIdentities = readSentRows(data['identities']);

	// Neither o2m shape: refused when it is written
	if (sentEmails === null || sentIdentities === null) {
		return data;
	}

	// Refused when it is written: Postgres fails on an id that is no uuid
	if (!account.isNew && !isValidUuid(String(account.key))) {
		return data;
	}

	const settledData = { ...data };

	const sentSecrets = NULLABLE_SECRET_FIELDS.filter((secretField) => {
		return secretField === 'tfa_secret'
			? secretField in data
			: data[secretField] === null;
	});

	if (!account.isNew && sentSecrets.length > 0) {
		const storedAccount: Partial<Item> | undefined = await context.knex
			.select(...NULLABLE_SECRET_FIELDS)
			.from('directus_users')
			.where('id', account.key!)
			.first();

		for (const secretField of sentSecrets) {
			if (storedAccount?.[secretField] === data[secretField]) {
				delete settledData[secretField];
			}
		}
	}

	const computedFields = COMPUTED_USER_FIELDS
		.filter((fieldName) => fieldName in data);

	const namesStoredRow = [...sentEmails, ...sentIdentities].some(({ row }) => {
		return ['id', 'user', 'email', 'identities']
			.some((fieldName) => fieldName in row);
	});

	if (!namesStoredRow && computedFields.length === 0) {
		return settledData;
	}

	// Before the unchanged rows leave: two sent flags contradict each other
	refuseDoublyFlaggedContact(sentEmails.map(({ row }) => row));

	const { addressRows, hoistedIdentities, listedIdentities }
		= hoistNestedIdentities(sentEmails);

	const identityRows = mergeSentIdentities(
		context.schema,
		[...hoistedIdentities, ...sentIdentities],
	);

	refuseMaskedSecrets(identityRows.map(({ row }) => row), ['auth_data']);

	const settledEmails = await settleSentRows(
		context,
		EMAILS_COLLECTION,
		'address',
		data['emails'],
		addressRows,
		account,
	);

	const settledIdentities = await settleSentRows(
		context,
		IDENTITIES_COLLECTION,
		'identity',
		data['identities'],
		identityRows,
		account,
	);

	refuseUnlinkedIdentities(listedIdentities, settledIdentities);

	refuseIdentitiesOfRemovedAddresses(
		identityRows,
		settledIdentities.ownRows,
		settledEmails.removedIds,
	);

	for (const [nestedAlias, settledRows] of [
		['emails', settledEmails],
		['identities', settledIdentities],
	] as const) {
		const nestedAlterations = toAlterations(data[nestedAlias], settledRows);

		if (isEmpty(nestedAlterations)) {
			delete settledData[nestedAlias];
		}
		else {
			settledData[nestedAlias] = nestedAlterations;
		}
	}

	const writtenEmails = listWrittenRows(settledEmails);

	const computedValues = {
		contact_email: findContactEmail(writtenEmails),
		primary_identifier: findPrimaryIdentifier(
			writtenEmails,
			listWrittenRows(settledIdentities),
		),
	};

	for (const computedField of computedFields) {
		if (computedValues[computedField] === (data[computedField] ?? null)) {
			delete settledData[computedField];
		}
	}

	return settledData;
}
