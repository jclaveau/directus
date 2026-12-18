import { DirectusFile } from "./file.cjs";
import { DirectusUserIdentity } from "./user-identity.cjs";
import { DirectusUserEmail } from "./user-email.cjs";
import { DirectusRole } from "./role.cjs";
import { DirectusPolicy } from "./policy.cjs";
import { MergeCoreCollection } from "../types/schema.cjs";

//#region src/schema/user.d.ts

/**
 * directus_users type
 */
type DirectusUser<Schema = any> = MergeCoreCollection<Schema, 'directus_users', {
  id: string;
  first_name: string | null;
  last_name: string | null;
  emails: DirectusUserEmail<Schema>[] | string[];
  identities: DirectusUserIdentity<Schema>[] | string[];
  /** The address of the primary email row, computed */
  primary_email: string | null;
  password: string | null;
  location: string | null;
  title: string | null;
  description: string | null;
  tags: string[] | null;
  avatar: DirectusFile<Schema> | string | null;
  language: string | null;
  theme: string | null;
  tfa_secret: string | null;
  status: string;
  role: DirectusRole<Schema> | string | null;
  token: string | null;
  last_access: 'datetime' | null;
  last_page: string | null;
  email_notifications: boolean | null;
  appearance: string | null;
  theme_dark: string | null;
  theme_light: string | null;
  theme_light_overrides: Record<string, unknown> | null;
  theme_dark_overrides: Record<string, unknown> | null;
  policies: string[] | DirectusPolicy<Schema>[];
}>;
/**
 * A directus_users create or update body: the api refuses an `email` key, a
 * user's addresses are written as nested emails
 */
type DirectusUserPayload<Schema = any> = Partial<Omit<DirectusUser<Schema>, 'emails' | 'identities' | 'primary_email'>> & {
  emails?: Partial<DirectusUserEmail<Schema>>[] | string[] | DirectusUserNestedChanges<DirectusUserEmail<Schema>>;
  identities?: Partial<DirectusUserIdentity<Schema>>[] | string[] | DirectusUserNestedChanges<DirectusUserIdentity<Schema>>;
};
/**
 * Point 16 A: the nested changes of a user's emails or identities, as the
 * api's `{ create, update, delete }` alias payload takes them
 */
type DirectusUserNestedChanges<NestedRow extends {
  id: string;
}> = {
  create?: Partial<NestedRow>[];
  update?: (Partial<NestedRow> & Pick<NestedRow, 'id'>)[];
  delete?: NestedRow['id'][];
};
//#endregion
export { DirectusUser, DirectusUserNestedChanges, DirectusUserPayload };
//# sourceMappingURL=user.d.cts.map