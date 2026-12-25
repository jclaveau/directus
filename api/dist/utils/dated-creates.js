import { isNil } from "./lodash-es-used.js";
import { transaction } from "./transaction.js";
import { isMissingPrimaryKey } from "./is-primary-key.js";
import { fireNestedActionEvents } from "./clear-caches-then-fire-actions.js";

//#region src/utils/dated-creates.ts
function isDatedRow(createdRow) {
	return !isNil(createdRow["date_created"]);
}
/** A top-level create commits its rows with the dates they keep */
async function createInTransaction(knex, opts, createRows) {
	const heldActionEvents = [];
	const writtenKeys = await transaction(knex, (trx) => {
		return createRows(trx, {
			...opts,
			bypassEmitAction: opts.bypassEmitAction ?? ((actionEvent) => heldActionEvents.push(actionEvent))
		});
	}, () => {
		heldActionEvents.length = 0;
	});
	await fireNestedActionEvents(heldActionEvents);
	return writtenKeys;
}
/** `date_created` is stamped on create, an import keeps its own date */
async function writeCreationDates(trx, collection, createdRows, writtenKeys, keepsDate) {
	for (const [rowIndex, createdRow] of createdRows.entries()) {
		const writtenKey = writtenKeys[rowIndex];
		if (keepsDate(createdRow) && !isMissingPrimaryKey(writtenKey)) await trx.update({ date_created: createdRow["date_created"] }).from(collection).where("id", writtenKey);
	}
}

//#endregion
export { createInTransaction, isDatedRow, writeCreationDates };