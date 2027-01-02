import { EMAIL_IDENTITY_KIND } from "./utils/stored-user-identities.js";

//#region src/auth/auth.ts
var AuthProtocol = class {
	knex;
	schema;
	/** The `kind` of the identities this provider logs in with */
	identityKind;
	constructor(options, config) {
		this.knex = options.knex;
		this.schema = options.schema;
		this.identityKind = config["provider"] ?? EMAIL_IDENTITY_KIND;
	}
	/**
	* 168 A: the account a payload logs in to, and the identity proving it,
	* null for a password login: an address is no identity.
	*
	* @throws InvalidCredentialsError
	*/
	async getLoginAccount(payload, options) {
		const loginIdentity = await this.getIdentity(payload, options);
		return {
			userId: String(loginIdentity.user),
			identity: loginIdentity
		};
	}
	/**
	* Check with the (external) provider if the user is allowed entry to Directus
	*
	* @param _user User information
	* @param _payload Any data that the user might've provided
	* @throws InvalidCredentialsError
	* @returns Data to be stored with the session
	*/
	async login(_user, _payload) {}
	/**
	* Handle user session refresh
	*
	* @param _user User information
	* @throws InvalidCredentialsError
	*/
	async refresh(_user) {}
	/**
	* Handle user session termination
	*
	* @param _user User information
	*/
	async logout(_user) {}
};

//#endregion
export { AuthProtocol };