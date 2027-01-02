import { ItemsService } from "./items.js";
import { isIP } from "node:net";

//#region src/services/auth-events.ts
const AUTH_EVENTS_COLLECTION = "directus_auth_events";
/** Read-only over REST: `recordAuthEvents` writes, the retention skips it */
var AuthEventsService = class extends ItemsService {
	constructor(options) {
		super(AUTH_EVENTS_COLLECTION, options);
	}
};
/**
* 303 A: a proxy hands on the ip its client sent. One that is no address is
* left out, as is a zone id, of any length: neither refuses the write.
*/
function toStoredIp(ip) {
	return ip !== null && isIP(ip) !== 0 && !ip.includes("%") ? ip : null;
}
/** Through the service, with no accountability: a cached read is purged */
async function recordAuthEvents(context, authEvents) {
	if (authEvents.length === 0) return;
	const eventDate = /* @__PURE__ */ new Date();
	await new AuthEventsService({
		knex: context.knex,
		schema: context.schema,
		accountability: null
	}).createMany(authEvents.map((authEvent) => {
		return {
			from_user: null,
			to_user: null,
			...authEvent,
			user_created: context.requester.user,
			ip: toStoredIp(context.requester.ip),
			date_created: eventDate
		};
	}), { bypassEmitAction: context.bypassEmitAction });
}

//#endregion
export { AUTH_EVENTS_COLLECTION, AuthEventsService, recordAuthEvents };