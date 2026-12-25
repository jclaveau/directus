import { DirectusUserEmail } from "./user-email.cjs";
import { DirectusUser } from "./user.cjs";
import { MergeCoreCollection } from "../types/schema.cjs";

//#region src/schema/user-identity.d.ts

/**
 * directus_user_identities type
 */
type DirectusUserIdentity<Schema = any> = MergeCoreCollection<Schema, 'directus_user_identities', {
  id: string;
  user: DirectusUser<Schema> | string;
  /** The SSO provider that vouches for `value`, or `mail-link` */
  kind: string;
  value: string;
  date_created: 'datetime';
  email: DirectusUserEmail<Schema> | string | null;
  user_verified: DirectusUser<Schema> | string | null;
  auth_data: Record<string, any> | null;
  user_info: Record<string, unknown> | null;
  scope: string | null;
}>;
//#endregion
export { DirectusUserIdentity };
//# sourceMappingURL=user-identity.d.cts.map