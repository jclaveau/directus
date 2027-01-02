import { transactionHoldingActions } from "./transaction-holding-actions.js";
import { emitActionEvents } from "../services/items.js";

//#region src/utils/transaction-emitting-actions.ts
/**
* `transactionHoldingActions` for writes no caller's transaction holds: the
* action events passed to `bypassEmitAction` are emitted once it committed.
*/
async function transactionEmittingActions(knex, handler) {
	const heldActionEvents = [];
	const writtenResult = await transactionHoldingActions(knex, heldActionEvents, (trx) => {
		return handler(trx, (actionEvent) => {
			heldActionEvents.push(actionEvent);
		});
	});
	await emitActionEvents(heldActionEvents, {});
	return writtenResult;
}

//#endregion
export { transactionEmittingActions };