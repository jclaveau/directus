import type { SchemaOverview } from '@directus/types';
import type { Knex } from 'knex';
import type {
	AuthProtocolOptions,
	IdentityLookupOptions,
	User,
	UserIdentity,
} from '../types/index.js';
import { EMAIL_IDENTITY_KIND } from './utils/stored-user-identities.js';

export abstract class AuthProtocol {
	knex: Knex;
	schema: SchemaOverview;
	/** The `kind` of the identities this provider logs in with */
	identityKind: string;

	constructor(options: AuthProtocolOptions, config: Record<string, any>) {
		this.knex = options.knex;
		this.schema = options.schema;
		this.identityKind = config['provider'] ?? EMAIL_IDENTITY_KIND;
	}

	/**
	 * Get the identity a provider payload logs in with, links or registers
	 *
	 * Point 29.3 B: every protocol finds the identity itself; the user id is its
	 * `user`.
	 *
	 * @throws InvalidCredentialsError
	 */
	abstract getIdentity(
		payload: Record<string, any>,
		options: IdentityLookupOptions,
	): Promise<UserIdentity>;

	/**
	 * 168 A: the account a payload logs in to, and the identity proving it,
	 * null for a password login: an address is no identity.
	 *
	 * @throws InvalidCredentialsError
	 */
	async getLoginAccount(
		payload: Record<string, any>,
		options: IdentityLookupOptions,
	): Promise<{ userId: string; identity: UserIdentity | null }> {
		const loginIdentity = await this.getIdentity(payload, options);

		return { userId: String(loginIdentity.user), identity: loginIdentity };
	}

	/**
	 * Verify user password
	 *
	 * @param user User information
	 * @param password User password
	 * @throws InvalidCredentialsError
	 */
	abstract verify(user: User, password?: string): Promise<void>;

	/**
	 * Check with the (external) provider if the user is allowed entry to Directus
	 *
	 * @param _user User information
	 * @param _payload Any data that the user might've provided
	 * @throws InvalidCredentialsError
	 * @returns Data to be stored with the session
	 */
	async login(_user: User, _payload: Record<string, any>): Promise<void> {
		return;
	}

	/**
	 * Handle user session refresh
	 *
	 * @param _user User information
	 * @throws InvalidCredentialsError
	 */
	async refresh(_user: User): Promise<void> {
		return;
	}

	/**
	 * Handle user session termination
	 *
	 * @param _user User information
	 */
	async logout(_user: User): Promise<void> {
		return;
	}
}
