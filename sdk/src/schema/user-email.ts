import type { MergeCoreCollection } from '../index.js';
import type { DirectusUserIdentity } from './user-identity.js';
import type { DirectusUser } from './user.js';

/**
 * directus_user_emails type
 */
export type DirectusUserEmail<Schema = any> = MergeCoreCollection<
	Schema,
	'directus_user_emails',
	{
		id: string; // uuid
		user: DirectusUser<Schema> | string;
		address: string;
		primary: boolean;
		verified: boolean;
		date_created: 'datetime';
		date_verified: 'datetime' | null;
		user_verified: DirectusUser<Schema> | string | null;
		identities: DirectusUserIdentity<Schema>[] | string[];
	}
>;
