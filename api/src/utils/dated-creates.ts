import type {
	ActionEventParams,
	Item,
	MutationOptions,
	PrimaryKey,
} from '@directus/types';
import type { Knex } from 'knex';
import { fireNestedActionEvents } from './clear-caches-then-fire-actions.js';
import { isMissingPrimaryKey } from './is-primary-key.js';
import { isNil } from './lodash-es-used.js';
import { transaction } from './transaction.js';

export function isDatedRow(createdRow: Partial<Item>): boolean {
	return !isNil(createdRow['date_created']);
}

/** A top-level create commits its rows with the dates they keep */
export async function createInTransaction(
	knex: Knex,
	opts: MutationOptions,
	createRows: (trx: Knex, trxOpts: MutationOptions) => Promise<PrimaryKey[]>,
): Promise<PrimaryKey[]> {
	const heldActionEvents: ActionEventParams[] = [];

	const writtenKeys = await transaction(
		knex,
		(trx) => {
			return createRows(trx, {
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

/** `date_created` is stamped on create, an import keeps its own date */
export async function writeCreationDates(
	trx: Knex,
	collection: string,
	createdRows: Partial<Item>[],
	writtenKeys: PrimaryKey[],
	keepsDate: (createdRow: Partial<Item>) => boolean,
): Promise<void> {
	for (const [rowIndex, createdRow] of createdRows.entries()) {
		const writtenKey = writtenKeys[rowIndex];

		// A row a filter cancelled holds a null key
		if (keepsDate(createdRow) && !isMissingPrimaryKey(writtenKey)) {
			await trx
				.update({ date_created: createdRow['date_created'] })
				.from(collection)
				.where('id', writtenKey);
		}
	}
}
