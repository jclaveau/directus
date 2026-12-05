import { DirectusUser } from "./user.cjs";
import { MergeCoreCollection } from "../types/schema.cjs";

//#region src/schema/user-identity.d.ts

/**
 * directus_user_identities type
 */
type DirectusUserIdentity<Schema = any> = MergeCoreCollection<Schema, 'directus_user_identities', {
  id: string;
  user: DirectusUser<Schema> | string;
  /** `email`, or the name of the SSO provider that vouches for `value` */
  kind: string;
  value: string;
  verified: boolean;
  primary: boolean;
  date_created: 'datetime';
  date_verified: 'datetime' | null;
  user_verified: DirectusUser<Schema> | string | null;
  email: string | null;
  auth_data: Record<string, any> | null;
  user_info: Record<string, unknown> | null;
  scope: string | null;
}>;
//#endregion
export { DirectusUserIdentity };
//# sourceMappingURL=user-identity.d.cts.map