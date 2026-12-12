import type { Policy } from './policies.js';
export type Role = {
    id: string;
    name: string;
    description: string;
    icon: string;
    users: string[];
    parent: string | null;
};
export type Avatar = {
    id: string;
};
export type UserEmail = {
    id: string;
    user: string | User;
    address: string;
    /** The address the account is shown and mailed by; none flagged, the oldest */
    primary: boolean;
    verified: boolean;
    date_created: string;
    /** When the address was verified; null while unverified */
    date_verified: string | null;
    /** Who verified it; null for the api's flows or a deleted user */
    user_verified: string | null;
    /** The SSO identities whose provider proved the address */
    identities?: (string | UserIdentity)[];
};
export type UserIdentity = {
    id: string;
    user: string | User;
    /** The name of the SSO provider that vouches for `value` */
    kind: string;
    value: string;
    date_created: string;
    /** The address its provider proved, null when it proved none */
    email: string | UserEmail | null;
    auth_data: Record<string, any> | null;
    user_info: Record<string, unknown> | null;
    scope: string | null;
};
export type User = {
    id: string;
    status: 'draft' | 'invited' | 'unverified' | 'active' | 'suspended' | 'archived';
    first_name: string | null;
    last_name: string | null;
    emails: (string | UserEmail)[];
    identities: (string | UserIdentity)[];
    /** Computed from the emails: the primary address */
    primary_email?: string | null;
    /** Computed: the primary address, else an identity's `kind:value` */
    primary_identifier?: string | null;
    password: string | null;
    token: string | null;
    last_access: string | null;
    last_page: string | null;
    tfa_secret: string | null;
    appearance: 'auto' | 'dark' | 'light' | null;
    theme_light: string | null;
    theme_dark: string | null;
    theme_light_overrides: Record<string, unknown> | null;
    theme_dark_overrides: Record<string, unknown> | null;
    role: Role | null;
    policies: Policy[];
    language: string | null;
    text_direction: 'ltr' | 'rtl' | 'auto';
    avatar: Avatar | null;
    title: string | null;
    description: string | null;
    location: string | null;
    tags: string[] | null;
    email_notifications: boolean;
};
export type RegisterUserInput = {
    email: string;
    password: NonNullable<User['password']>;
    verification_url?: string | null;
    first_name?: User['first_name'];
    last_name?: User['last_name'];
};
export declare enum UserIntegrityCheckFlag {
    None = 0,
    /** Check if the number of remaining admin users is greater than 0 */
    RemainingAdmins = 1,
    /** Check if the number of users is within the limits */
    UserLimits = 2,
    All = 3
}
