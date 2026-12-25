import {
	ErrorCode,
	HitRateLimitError,
	InvalidCredentialsError,
	InvalidAuthProviderConfigError,
	UnexpectedResponseError,
	isDirectusError,
} from '@directus/errors';
import type {
	AuthProtocolConfig,
	AuthProtocolContext,
	AuthProtocolOptions,
	IdentityLookupOptions,
	User,
	UserIdentity,
} from '@directus/extensions-sdk/scalabus';
import ldap, {
	type Client,
	type Error as LdapError,
	type LDAPResult,
	type SearchCallbackResponse,
	type SearchEntry,
} from 'ldapjs';
import {
	ldapEntryToObject,
	readEntryValue,
	toDirectusError,
} from './ldap-entries.js';
import { createLdapRouter } from './ldap-router.js';

interface UserInfo {
	dn: string;
	uid?: string;
	firstName?: string;
	lastName?: string;
	email?: string;
	userAccountControl: number;
}

type SearchScope = 'base' | 'one' | 'sub';

// 0x2: ACCOUNTDISABLE
// 0x10: LOCKOUT
// 0x800000: PASSWORD_EXPIRED
const INVALID_ACCOUNT_FLAGS = 0x800012;

export function createLdapProtocol(
	protocolContext: AuthProtocolContext,
): AuthProtocolConfig {
	const { auth: authKit, logger: protocolLogger } = protocolContext;

	/**
	 * Point 1 A: a link or register bind spends the DN's login attempts. The
	 * window is `RATE_LIMITER_DURATION`: no account to suspend holds a DN not
	 * yet linked.
	 */
	const bindAttemptsLimiter = authKit.createRateLimiter('RATE_LIMITER', {
		keyPrefix: 'ldap-bind',
	});

	class LDAPAuthProtocol extends authKit.AuthProtocol {
		bindClient: Client;
		providerConfig: Record<string, any>;

		constructor(
			protocolOptions: AuthProtocolOptions,
			providerConfig: Record<string, any>,
		) { // bb-out-of-scope: #619 LDAP login
			super(protocolOptions, providerConfig);

			const {
				bindDn,
				bindPassword,
				userDn,
				provider,
				clientUrl,
			} = providerConfig;

			if (
				bindDn === undefined ||
				bindPassword === undefined ||
				!userDn ||
				!provider ||
				(!clientUrl && !providerConfig['client']?.socketPath)
			) {
				protocolLogger.error(`[ldap:${provider}] Invalid provider config`);
				throw new InvalidAuthProviderConfigError({ provider });
			}

			this.bindClient = ldap.createClient({
				url: clientUrl,
				reconnect: true,
				...typeof providerConfig['client'] === 'object'
					? providerConfig['client']
					: {},
			});

			this.bindClient.on('error', (clientError: LdapError) => {
				protocolLogger.warn(clientError, `[ldap:${provider}] Client error`);
			});

			this.providerConfig = providerConfig;
		}

		private async validateBindClient(): Promise<void> { // bb-out-of-scope: #619
			const { bindDn, bindPassword, provider } = this.providerConfig;

			return new Promise((resolve, reject) => {
				// Healthcheck bind user
				this.bindClient.search(
					bindDn,
					{},
					(
						searchError: LdapError | null,
						searchResponse: SearchCallbackResponse,
					) => {
						if (searchError) {
							reject(toDirectusError(searchError));
							return;
						}

						searchResponse.on('searchEntry', () => {
							resolve();
						});

						searchResponse.on('error', () => {
							// Attempt to rebind on search error
							this.bindClient.bind(
								bindDn,
								bindPassword,
								(bindError: LdapError | null) => {
									if (!bindError) {
										resolve();
										return;
									}

									const directusError = toDirectusError(bindError);

									if (isDirectusError(
										directusError,
										ErrorCode.InvalidCredentials,
									)) {
										protocolLogger.warn(`[ldap:${provider}] Invalid bind user`);
										reject(new InvalidAuthProviderConfigError({ provider }));
									}
									else {
										reject(directusError);
									}
								},
							);
						});

						searchResponse.on('end', (searchResult: LDAPResult | null) => {
							// Handle edge case where authenticated bind user cannot read
							// their own DN. Status `0` is success
							if (searchResult?.status !== 0) {
								protocolLogger.warn(
									`[ldap:${provider}] Failed to find bind user record`,
								);

								reject(new UnexpectedResponseError());
							}
						});
					},
				);
			});
		}

		private async fetchUserInfo(
			baseDn: string,
			searchFilter?: ldap.EqualityFilter,
			searchScope?: SearchScope,
		): Promise<UserInfo | undefined> { // bb-out-of-scope: #619 LDAP login
			const firstNameAttribute = this.providerConfig['firstNameAttribute']
				?? 'givenName';

			const lastNameAttribute = this.providerConfig['lastNameAttribute'] ?? 'sn';
			const mailAttribute = this.providerConfig['mailAttribute'] ?? 'mail';

			return new Promise((resolve, reject) => {
				// Search for the user in LDAP by filter
				this.bindClient.search(
					baseDn,
					{
						filter: searchFilter,
						scope: searchScope,
						attributes: [
							'uid',
							firstNameAttribute,
							lastNameAttribute,
							mailAttribute,
							'userAccountControl',
						],
					},
					(
						searchError: LdapError | null,
						searchResponse: SearchCallbackResponse,
					) => {
						if (searchError) {
							reject(toDirectusError(searchError));
							return;
						}

						searchResponse.on('searchEntry', (searchEntry: SearchEntry) => {
							const entryObject = ldapEntryToObject(searchEntry);

							const userInfo: UserInfo = {
								dn: searchEntry.pojo.objectName,
								userAccountControl: Number(
									readEntryValue(entryObject['userAccountControl']) ?? 0,
								),
							};

							const firstName = readEntryValue(entryObject[firstNameAttribute]);

							if (firstName) {
								userInfo.firstName = firstName;
							}

							const lastName = readEntryValue(entryObject[lastNameAttribute]);

							if (lastName) {
								userInfo.lastName = lastName;
							}

							const userEmail = readEntryValue(entryObject[mailAttribute]);

							if (userEmail) {
								userInfo.email = userEmail;
							}

							const userUid = readEntryValue(entryObject['uid']);

							if (userUid) {
								userInfo.uid = userUid;
							}

							resolve(userInfo);
						});

						searchResponse.on('error', (responseError: LdapError) => {
							reject(toDirectusError(responseError));
						});

						searchResponse.on('end', () => {
							resolve(undefined);
						});
					},
				);
			});
		}

		private async fetchUserGroups(
			baseDn: string,
			searchFilter?: ldap.EqualityFilter,
			searchScope?: SearchScope,
		): Promise<string[]> { // bb-out-of-scope: #619 LDAP login
			return new Promise((resolve, reject) => {
				let userGroups: string[] = [];

				// Search for the user info in LDAP by group attribute
				this.bindClient.search(
					baseDn,
					{
						filter: searchFilter,
						scope: searchScope,
						attributes: ['cn'],
					},
					(
						searchError: LdapError | null,
						searchResponse: SearchCallbackResponse,
					) => {
						if (searchError) {
							reject(toDirectusError(searchError));
							return;
						}

						searchResponse.on('searchEntry', (searchEntry: SearchEntry) => {
							const groupNames = ldapEntryToObject(searchEntry)['cn'];

							if (Array.isArray(groupNames)) {
								userGroups = [...userGroups, ...groupNames];
							}
							else if (groupNames) {
								userGroups.push(groupNames);
							}
						});

						searchResponse.on('error', (responseError: LdapError) => {
							reject(toDirectusError(responseError));
						});

						searchResponse.on('end', () => {
							resolve(userGroups);
						});
					},
				);
			});
		}

		override async getIdentity(
			loginPayload: Record<string, any>,
			lookupOptions: IdentityLookupOptions,
		): Promise<UserIdentity> { // bb-out-of-scope: #619 LDAP login
			if (!loginPayload['identifier']) {
				throw new InvalidCredentialsError();
			}

			await this.validateBindClient();

			const {
				userDn,
				userScope,
				userAttribute,
				groupDn,
				groupScope,
				groupAttribute,
				defaultRoleId,
				syncUserInfo,
			} = this.providerConfig;

			const userInfo = await this.fetchUserInfo(
				userDn,
				new ldap.EqualityFilter({
					attribute: userAttribute ?? 'cn',
					value: loginPayload['identifier'],
				}),
				userScope ?? 'one',
			);

			if (!userInfo?.dn) {
				throw new InvalidCredentialsError();
			}

			let userRole;

			if (groupDn) { // bb-out-of-scope: #753 provider roles
				const userGroups = await this.fetchUserGroups(
					groupDn,
					new ldap.EqualityFilter({
						attribute: groupAttribute ?? 'member',
						value: groupAttribute?.toLowerCase() === 'memberuid' && userInfo.uid
							? userInfo.uid
							: userInfo.dn,
					}),
					groupScope ?? 'one',
				);

				if (userGroups.length) {
					userRole = await this.knex
						.select('id')
						.from('directus_roles')
						.whereRaw(`LOWER(??) IN (${userGroups.map(() => '?')})`, [
							'name',
							...userGroups.map((groupName) => groupName.toLowerCase()),
						])
						.first();
				}
			}

			const updatePayload: Record<string, unknown> = {};

			// For the `auth.update` hook: a login never writes the role
			if (groupDn) { // bb-out-of-scope: #753 provider roles
				updatePayload['role'] = userRole?.id ?? defaultRoleId ?? null;
			}

			if (syncUserInfo) {
				updatePayload['first_name'] = userInfo.firstName;
				updatePayload['last_name'] = userInfo.lastName;
				updatePayload['email'] = userInfo.email;
			}

			// A link or a register writes before the login binds: the bind proves
			// the DN is the user's first
			if (lookupOptions.purpose !== 'login') {
				if (!loginPayload['password']) {
					throw new InvalidCredentialsError();
				}

				// Point 1 A: a closed registration answers before any bind
				if (lookupOptions.purpose === 'register') {
					await authKit.readPublicRegistrationOrRefuse(
						{ knex: this.knex, schema: this.schema },
						this.providerConfig['allowPublicRegistration'],
					);
				}

				await this.bindWithAttemptLimit(
					userInfo.dn,
					loginPayload['password'],
				);
			}

			return await authKit.resolveSsoIdentity(
				{ knex: this.knex, schema: this.schema },
				{
					logPrefix: `[ldap:${this.providerConfig['provider']}]`,
					provider: this.providerConfig['provider'],
					identifier: userInfo.dn,
					email: userInfo.email,
					requireVerifiedEmail:
						this.providerConfig['requireVerifiedEmail'] !== false,
					userInfo: { ...userInfo },
					scope: null,
					updatePayload,
					createPayload: {
						provider: this.providerConfig['provider'],
						first_name: userInfo.firstName,
						last_name: userInfo.lastName,
						email: userInfo.email,
						external_identifier: userInfo.dn,
						role: userRole?.id ?? defaultRoleId,
					},
					hookMeta: {
						identifier: userInfo.dn,
						provider: this.providerConfig['provider'],
						providerPayload: { userInfo, userRole },
					},
					allowPublicRegistration: this.providerConfig['allowPublicRegistration'],
				},
				lookupOptions,
			);
		}

		override async verify(
			verifiedUser: User,
			userPassword?: string,
		): Promise<void> { // bb-out-of-scope: #619 LDAP login
			if (
				verifiedUser.identity?.kind !== this.identityKind
				|| !userPassword
			) {
				throw new InvalidCredentialsError();
			}

			await this.bindAs(verifiedUser.identity.value, userPassword);
		}

		private async bindWithAttemptLimit(
			userDn: string,
			userPassword: string,
		): Promise<void> { // bb-out-of-scope: #619 LDAP login
			const { auth_login_attempts: allowedAttempts } = await new protocolContext
				.services
				.SettingsService({ knex: this.knex, schema: this.schema })
				.readSingleton({ fields: ['auth_login_attempts'] });

			// No attempts setting limits no login, so no bind either
			if (allowedAttempts === null || allowedAttempts === undefined) {
				return await this.bindAs(userDn, userPassword);
			}

			const limiterKey = `${this.providerConfig['provider']}:${userDn}`;

			bindAttemptsLimiter.points = allowedAttempts;

			try {
				await bindAttemptsLimiter.consume(limiterKey);
			}
			catch (limiterError) {
				if (limiterError instanceof authKit.RateLimiterRes) {
					throw new HitRateLimitError({
						limit: allowedAttempts,
						reset: new Date(Date.now() + limiterError.msBeforeNext),
					});
				}

				throw limiterError;
			}

			await this.bindAs(userDn, userPassword);
			await bindAttemptsLimiter.delete(limiterKey);
		}

		private async bindAs(
			userDn: string,
			userPassword: string | undefined,
		): Promise<void> { // bb-out-of-scope: #619 LDAP login
			if (!userPassword) {
				throw new InvalidCredentialsError();
			}

			return new Promise((resolve, reject) => {
				const userClient = ldap.createClient({
					url: this.providerConfig['clientUrl'],
					...typeof this.providerConfig['client'] === 'object'
						? this.providerConfig['client']
						: {},
					reconnect: false,
				});

				userClient.on('error', (clientError: LdapError) => {
					reject(toDirectusError(clientError));
				});

				userClient.bind(
					userDn,
					userPassword,
					(bindError: LdapError | null) => {
						if (bindError) {
							reject(toDirectusError(bindError));
						}
						else {
							resolve();
						}

						userClient.destroy();
					},
				);
			});
		}

		override async login(
			loginUser: User,
			loginPayload: Record<string, any>,
		): Promise<void> { // bb-out-of-scope: #619 LDAP login
			await this.verify(loginUser, loginPayload['password']);
		}

		override async refresh(
			sessionUser: User,
		): Promise<void> { // bb-out-of-scope: #619 LDAP login
			await this.validateBindClient();

			if (!sessionUser.identity) {
				throw new InvalidCredentialsError();
			}

			const userInfo = await this.fetchUserInfo(sessionUser.identity.value);

			if (
				userInfo?.userAccountControl
				&& userInfo.userAccountControl & INVALID_ACCOUNT_FLAGS
			) {
				throw new InvalidCredentialsError();
			}
		}
	}

	return {
		protocolClass: LDAPAuthProtocol,
		createRouter: (providerName, flowPurpose) => {
			// 156 A: an LDAP password proves its user at `POST /auth/reauthenticate`
			if (flowPurpose === 'reauthenticate') {
				return undefined;
			}

			return createLdapRouter(protocolContext, providerName, flowPurpose);
		},
	};
}
