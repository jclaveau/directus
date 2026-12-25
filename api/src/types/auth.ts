export type {
	AuthProtocolOptions,
	FlowPurpose,
	IdentityLookupOptions,
	SsoProfile,
	User,
	UserIdentity,
} from '@directus/extensions/scalabus';

export type AuthData = Record<string, any> | null;

export interface Session {
	token: string;
	expires: Date;
	share: string;
}

export type DirectusTokenPayload = {
	id?: string;
	role: string | null;
	session?: string;
	app_access: boolean | number;
	admin_access: boolean | number;
	share?: string;
};

export type ShareData = {
	share_id: string;
	share_start: Date;
	share_end: Date;
	share_times_used: number;
	share_max_uses?: number;
	share_password?: string;
};

export type AuthenticationMode = 'json' | 'cookie' | 'session';
