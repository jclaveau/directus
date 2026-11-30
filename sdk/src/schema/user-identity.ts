import type { MergeCoreCollection } from '../index.js';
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
		/** `password`, or the name of the SSO provider that vouches for `value` */
		kind: string;
		value: string;
		verified: boolean;
		primary: boolean;
		date_created: 'datetime';
		provider_email: string | null;
		auth_data: Record<string, any> | null;
		user_info: Record<string, unknown> | null;
		scope: string | null;
	}
>;
