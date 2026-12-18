import { DirectusAuthEvent } from "../../../schema/auth-event.cjs";
import { ApplyQueryFields } from "../../../types/output.cjs";
import { Query } from "../../../types/query.cjs";
import { RestCommand } from "../../types.cjs";

//#region src/rest/commands/read/auth-events.d.ts
type ReadAuthEventOutput<Schema, TQuery extends Query<Schema, Item>, Item extends object = DirectusAuthEvent<Schema>> = ApplyQueryFields<Schema, Item, TQuery['fields']>;
/**
 * Returns the auth events: which account an address or an identity left or came to.
 * @param query The query parameters
 * @returns An array of up to limit auth events, empty when none is available.
 */
declare const readAuthEvents: <Schema, const TQuery extends Query<Schema, DirectusAuthEvent<Schema>>>(query?: TQuery) => RestCommand<ReadAuthEventOutput<Schema, TQuery>[], Schema>;
/**
 * Returns a single auth event by primary key.
 * @param key The primary key of the auth event
 * @param query The query parameters
 * @returns Returns an auth event if a valid primary key was provided.
 * @throws Will throw if key is empty
 */
declare const readAuthEvent: <Schema, const TQuery extends Query<Schema, DirectusAuthEvent<Schema>>>(key: DirectusAuthEvent<Schema>["id"], query?: TQuery) => RestCommand<ReadAuthEventOutput<Schema, TQuery>, Schema>;
//#endregion
export { ReadAuthEventOutput, readAuthEvent, readAuthEvents };
//# sourceMappingURL=auth-events.d.cts.map