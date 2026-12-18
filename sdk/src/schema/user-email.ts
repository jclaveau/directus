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
		date_created: 'datetime';
		identities: DirectusUserIdentity<Schema>[] | string[];
	}
>;

/**
 * 240 A: an address as an admin creates it. The three proof keys write the
 * mail-link identity verifying it, no address reads them back.
 */
export type DirectusUserEmailPayload<Schema = any> =
	& Partial<DirectusUserEmail<Schema>>
	& {
		verified?: boolean;
		date_verified?: string | null;
		user_verified?: string | null; // uuid
	};
