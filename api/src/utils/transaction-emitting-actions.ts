import type { ActionEventParams } from '@directus/types';
import type { Knex } from 'knex';
import { emitActionEvents } from '../services/items.js';
import { transactionHoldingActions } from './transaction-holding-actions.js';

export type EmittingHandler<T> = (
	trx: Knex,
	bypassEmitAction: (actionEvent: ActionEventParams) => void,
) => Promise<T>;

/**
 * `transactionHoldingActions` for writes no caller's transaction holds: the
 * action events passed to `bypassEmitAction` are emitted once it committed.
 */
export async function transactionEmittingActions<T>(
	knex: Knex,
	handler: EmittingHandler<T>,
): Promise<T> {
	const heldActionEvents: ActionEventParams[] = [];

	const writtenResult = await transactionHoldingActions(
		knex,
		heldActionEvents,
		(trx) => {
			return handler(trx, (actionEvent) => {
				heldActionEvents.push(actionEvent);
			});
		},
	);

	await emitActionEvents(heldActionEvents, {});

	return writtenResult;
}
