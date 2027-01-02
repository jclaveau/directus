import type {
	AbstractServiceOptions,
	MutationOptions,
	SchemaOverview,
} from '@directus/types';
import type { Knex } from 'knex';
import { isIP } from 'node:net';
import { ItemsService } from './items.js';

export const AUTH_EVENTS_COLLECTION = 'directus_auth_events';

/**
 * 174 B: what happened to the addresses and identities of the accounts
 *
 * - `address_register`: the account `to_user` signed up with the address
 * - `address_add`: the address was added to the existing account `to_user`
 * - `address_claim`: someone proved an unverified address of `from_user`
 * - `address_take_back`: the address left `from_user` for `to_user`
 * - `address_remove`: the address was removed from `from_user`
 * - `identity_link`: an SSO login was added to the existing account `to_user`,
 *   with the address it proved, null when it proved none (431 A)
 */
export type AuthEventName =
	| 'address_register'
	| 'address_add'
	| 'address_claim'
	| 'address_take_back'
	| 'address_remove'
	| 'identity_link';

export type AuthEvent = {
	id: number;
	event: AuthEventName;
	address: string | null;
	from_user: string | null;
	to_user: string | null;
	user_created: string | null;
	ip: string | null;
	date_created: string;
};

/**
 * 302 B: who made the request an event comes from, the account's owner or an
 * admin; a null user when the request proved none
 */
export type AuthEventRequester = {
	user: string | null;
	ip: string | null;
};

/** Read-only over REST: `recordAuthEvents` writes, the retention skips it */
export class AuthEventsService extends ItemsService<AuthEvent> {
	constructor(options: AbstractServiceOptions) {
		super(AUTH_EVENTS_COLLECTION, options);
	}
}

/**
 * 303 A: a proxy hands on the ip its client sent. One that is no address is
 * left out, as is a zone id, of any length: neither refuses the write.
 */
function toStoredIp(ip: string | null): string | null {
	return ip !== null && isIP(ip) !== 0 && !ip.includes('%')
		? ip
		: null;
}

/** Through the service, with no accountability: a cached read is purged */
export async function recordAuthEvents(
	context: {
		knex: Knex;
		schema: SchemaOverview;
		requester: AuthEventRequester;
		bypassEmitAction?: MutationOptions['bypassEmitAction'];
	},
	authEvents: {
		event: AuthEventName;
		address: string | null;
		from_user?: string | null;
		to_user?: string | null;
	}[],
): Promise<void> {
	if (authEvents.length === 0) {
		return;
	}

	const eventDate = new Date();

	await new AuthEventsService({
		knex: context.knex,
		schema: context.schema,
		accountability: null,
	})
		.createMany(authEvents.map((authEvent) => {
			return {
				from_user: null,
				to_user: null,
				...authEvent,
				user_created: context.requester.user,
				ip: toStoredIp(context.requester.ip),
				date_created: eventDate as unknown as string,
			};
		}), { bypassEmitAction: context.bypassEmitAction });
}
