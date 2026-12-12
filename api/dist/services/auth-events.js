import { ItemsService } from "./items.js";

//#region src/services/auth-events.ts
const AUTH_EVENTS_COLLECTION = "directus_auth_events";
/** Read-only over REST: `recordAuthEvents` writes, the retention skips it */
var AuthEventsService = class extends ItemsService {
	constructor(options) {
		super(AUTH_EVENTS_COLLECTION, options);
	}
};
/** Through the service, with no accountability: a cached read is purged */
async function recordAuthEvents(context, authEvents) {
	if (authEvents.length === 0) return;
	const eventDate = /* @__PURE__ */ new Date();
	await new AuthEventsService({
		...context,
		accountability: null
	}).createMany(authEvents.map((authEvent) => {
		return {
			from_user: null,
			to_user: null,
			...authEvent,
			date: eventDate
		};
	}));
}

//#endregion
export { AUTH_EVENTS_COLLECTION, AuthEventsService, recordAuthEvents };