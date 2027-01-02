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
		/** The SSO provider that vouches for `value`, or `mail-link` */
		kind: string;
		value: string;
		date_created: 'datetime';
		email: DirectusUserEmail<Schema> | string | null;
		user_verified: DirectusUser<Schema> | string | null;
		auth_data: Record<string, any> | null;
		user_info: Record<string, unknown> | null;
		scope: string | null;
	}
>;
