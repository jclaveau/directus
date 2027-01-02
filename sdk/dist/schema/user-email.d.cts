import { DirectusUserIdentity } from "./user-identity.cjs";
import { DirectusUser } from "./user.cjs";
import { MergeCoreCollection } from "../types/schema.cjs";

//#region src/schema/user-email.d.ts

/**
 * directus_user_emails type
 */
type DirectusUserEmail<Schema = any> = MergeCoreCollection<Schema, 'directus_user_emails', {
  id: string;
  user: DirectusUser<Schema> | string;
  address: string;
  contact: boolean;
  date_created: 'datetime';
  identities: DirectusUserIdentity<Schema>[] | string[];
}>;
//#endregion
export { DirectusUserEmail };
//# sourceMappingURL=user-email.d.cts.map