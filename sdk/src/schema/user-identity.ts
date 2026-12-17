import type { MergeCoreCollection } from '../index.js';
import type { DirectusUserEmail } from './user-email.js';
import type { DirectusUser } from './user.js';

/**
 * directus_user_identities type
 */
export type DirectusUserIdentity<Schema = any> = MergeCoreCollection<
	Schema,
	'directus_user_identities',
	{
		id: string; // uuid
		user: DirectusUser<Schema> | string;
		/** The name of the SSO provider that vouches for `value` */
		kind: string;
		value: string;
		date_created: 'datetime';
		email: DirectusUserEmail<Schema> | string | null;
		auth_data: Record<string, any> | null;
		user_info: Record<string, unknown> | null;
		scope: string | null;
	}
>;
