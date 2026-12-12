import type { DirectusAuthEvent } from '../../../schema/auth-event.js';
import type { ApplyQueryFields, Query } from '../../../types/index.js';
import type { RestCommand } from '../../types.js';
import { throwIfEmpty } from '../../utils/index.js';

export type ReadAuthEventOutput<
	Schema,
	TQuery extends Query<Schema, Item>,
	Item extends object = DirectusAuthEvent<Schema>,
> = ApplyQueryFields<Schema, Item, TQuery['fields']>;

/**
 * Returns the auth events: which account an address or an identity left or came to.
 * @param query The query parameters
 * @returns An array of up to limit auth events, empty when none is available.
 */
export const readAuthEvents = <
	Schema,
	const TQuery extends Query<Schema, DirectusAuthEvent<Schema>>,
>(
	query?: TQuery,
): RestCommand<ReadAuthEventOutput<Schema, TQuery>[], Schema> => {
	return () => {
		return {
			path: `/auth-events`,
			params: query ?? {},
			method: 'GET',
		};
	};
};

/**
 * Returns a single auth event by primary key.
 * @param key The primary key of the auth event
 * @param query The query parameters
 * @returns Returns an auth event if a valid primary key was provided.
 * @throws Will throw if key is empty
 */
export const readAuthEvent = <
	Schema,
	const TQuery extends Query<Schema, DirectusAuthEvent<Schema>>,
>(
	key: DirectusAuthEvent<Schema>['id'],
	query?: TQuery,
): RestCommand<ReadAuthEventOutput<Schema, TQuery>, Schema> => {
	return () => {
		throwIfEmpty(String(key), 'Key cannot be empty');

		return {
			path: `/auth-events/${key}`,
			params: query ?? {},
			method: 'GET',
		};
	};
};
