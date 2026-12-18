import { MergeCoreCollection } from "../types/schema.cjs";

//#region src/schema/auth-event.d.ts

/**
 * directus_auth_events type
 */
type DirectusAuthEvent<Schema = any> = MergeCoreCollection<Schema, 'directus_auth_events', {
  id: number;
  event: 'address_register' | 'address_claim' | 'address_take_back' | 'address_remove' | 'identity_link';
  address: string | null;
  /** The account the address left, kept after its deletion */
  from_user: string | null;
  /** The account the address or the identity came to */
  to_user: string | null;
  date: 'datetime';
}>;
//#endregion
export { DirectusAuthEvent };
//# sourceMappingURL=auth-event.d.cts.map