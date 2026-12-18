import type { MergeCoreCollection } from '../index.js';
import type { DirectusRole } from './role.js';
import type { DirectusFile } from './file.js';
import type { DirectusPolicy } from './policy.js';
import type { DirectusUserEmail, DirectusUserEmailPayload } from './user-email.js';
import type { DirectusUserIdentity } from './user-identity.js';

/**
 * directus_users type
 */
export type DirectusUser<Schema = any> = MergeCoreCollection<
	Schema,
	'directus_users',
	{
		id: string; // uuid
		first_name: string | null;
		last_name: string | null;
		emails: DirectusUserEmail<Schema>[] | string[];
		identities: DirectusUserIdentity<Schema>[] | string[];
		/** The address of the primary email row, computed */
		primary_email: string | null;
		password: string | null; // will just be *s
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
	}
>;

/**
 * A directus_users create or update body: the api refuses an `email` key, a
 * user's addresses are written as nested emails
 */
export type DirectusUserPayload<Schema = any> = Partial<
	Omit<DirectusUser<Schema>, 'emails' | 'identities' | 'primary_email'>
> & {
	emails?:
		| DirectusUserEmailPayload<Schema>[]
		| string[]
		| DirectusUserNestedChanges<
			DirectusUserEmail<Schema>,
			DirectusUserEmailPayload<Schema>
		>;
	identities?:
		| Partial<DirectusUserIdentity<Schema>>[]
		| string[]
		| DirectusUserNestedChanges<DirectusUserIdentity<Schema>>;
};

/**
 * Point 16 A: the nested changes of a user's emails or identities, as the
 * api's `{ create, update, delete }` alias payload takes them
 */
export type DirectusUserNestedChanges<
	NestedRow extends { id: string },
	CreatedRow = Partial<NestedRow>,
> = {
	create?: CreatedRow[];
	update?: (Partial<NestedRow> & Pick<NestedRow, 'id'>)[];
	delete?: NestedRow['id'][];
};
