import type { AbstractServiceOptions, SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import { ItemsService } from './items.js';

export const AUTH_EVENTS_COLLECTION = 'directus_auth_events';

/**
 * 174 B: what happened to the addresses and identities of the accounts
 *
 * - `address_register`: the account `to_user` signed up with the address
 * - `address_claim`: someone proved an unverified address of `from_user`
 * - `address_take_back`: the address left `from_user` for `to_user`
 * - `address_remove`: the address was removed from `from_user`
 * - `identity_link`: an SSO login joined `to_user`, who holds its address
 */
export type AuthEventName =
	| 'address_register'
	| 'address_claim'
	| 'address_take_back'
	| 'address_remove'
	| 'identity_link';

export type AuthEvent = {
	id: number;
	event: AuthEventName;
	address: string;
	from_user: string | null;
	to_user: string | null;
	date: string;
};

/** Read-only over REST: `recordAuthEvents` writes, the retention skips it */
export class AuthEventsService extends ItemsService<AuthEvent> {
	constructor(options: AbstractServiceOptions) {
		super(AUTH_EVENTS_COLLECTION, options);
	}
}

/** Through the service, with no accountability: a cached read is purged */
export async function recordAuthEvents(
	context: { knex: Knex; schema: SchemaOverview },
	authEvents: {
		event: AuthEventName;
		address: string;
		from_user?: string | null;
		to_user?: string | null;
	}[],
): Promise<void> {
	if (authEvents.length === 0) {
		return;
	}

	const eventDate = new Date();

	await new AuthEventsService({ ...context, accountability: null })
		.createMany(authEvents.map((authEvent) => {
			return {
				from_user: null,
				to_user: null,
				...authEvent,
				date: eventDate as unknown as string,
			};
		}));
}
