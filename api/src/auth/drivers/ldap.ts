import { useEnv } from '@directus/env';
import {
	ErrorCode,
	HitRateLimitError,
	InvalidCredentialsError,
	InvalidPayloadError,
	InvalidProviderConfigError,
	ServiceUnavailableError,
	UnexpectedResponseError,
	isDirectusError,
} from '@directus/errors';
import type { Accountability } from '@directus/types';
import { Router } from 'express';
import Joi from 'joi';
import type { Client, Error, LDAPResult, SearchCallbackResponse, SearchEntry } from 'ldapjs';
import ldap from 'ldapjs';
import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from '../../constants.js';
import { useLogger } from '../../logger/index.js';
import { respond } from '../../middleware/respond.js';
import { createDefaultAccountability } from '../../permissions/utils/create-default-accountability.js';
import { createRateLimiter, RateLimiterRes } from '../../rate-limiter.js';
import { AuthenticationService } from '../../services/authentication.js';
import { SettingsService } from '../../services/settings.js';
import {
	readOpenPublicRegistration,
	UsersService,
} from '../../services/users.js';
import type {
	AuthDriverOptions,
	AuthenticationMode,
	IdentityLookupOptions,
	IdentityPurpose,
	User,
	UserIdentity,
} from '../../types/index.js';
import asyncHandler from '../../utils/async-handler.js';
import { getIPFromReq } from '../../utils/get-ip-from-req.js';
import { stall } from '../../utils/stall.js';
import { AuthDriver } from '../auth.js';
import { getAuthProvider } from '../../auth.js';
import { getLinkUser } from '../utils/link-user.js';
import { resolveSsoIdentity } from '../utils/sso-identity.js';
import { isEmailUnverified } from '../utils/verified-email.js';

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

/**
 * Point 1 A: a link or register bind spends the DN's login attempts. The window
 * is `RATE_LIMITER_DURATION`: no account to suspend holds a DN not yet linked.
 */
const bindAttemptsLimiter = createRateLimiter('RATE_LIMITER', {
	keyPrefix: 'ldap-bind',
});

export class LDAPAuthDriver extends AuthDriver {
	bindClient: Client;
	usersService: UsersService;
	config: Record<string, any>;

	constructor(options: AuthDriverOptions, config: Record<string, any>) { // bb-out-of-scope: #619 LDAP login
		super(options, config);

		const logger = useLogger();

		const { bindDn, bindPassword, userDn, provider, clientUrl } = config;

		if (
			bindDn === undefined ||
			bindPassword === undefined ||
			!userDn ||
			!provider ||
			(!clientUrl && !config['client']?.socketPath)
		) {
			logger.error('Invalid provider config');
			throw new InvalidProviderConfigError({ provider });
		}

		const clientConfig = typeof config['client'] === 'object' ? config['client'] : {};

		this.bindClient = ldap.createClient({ url: clientUrl, reconnect: true, ...clientConfig });

		this.bindClient.on('error', (err: Error) => {
			logger.warn(err);
		});

		this.usersService = new UsersService({ knex: this.knex, schema: this.schema });
		this.config = config;
	}

	private async validateBindClient(): Promise<void> { // bb-out-of-scope: #619 LDAP login
		const logger = useLogger();

		const { bindDn, bindPassword, provider } = this.config;

		return new Promise((resolve, reject) => {
			// Healthcheck bind user
			this.bindClient.search(bindDn, {}, (err: Error | null, res: SearchCallbackResponse) => {
				if (err) {
					reject(handleError(err));
					return;
				}

				res.on('searchEntry', () => {
					resolve();
				});

				res.on('error', () => {
					// Attempt to rebind on search error
					this.bindClient.bind(bindDn, bindPassword, (err: Error | null) => {
						if (err) {
							const error = handleError(err);

							if (isDirectusError(error, ErrorCode.InvalidCredentials)) {
								logger.warn('Invalid bind user');
								reject(new InvalidProviderConfigError({ provider }));
							} else {
								reject(error);
							}
						} else {
							resolve();
						}
					});
				});

				res.on('end', (result: LDAPResult | null) => {
					// Handle edge case where authenticated bind user cannot read their own DN
					// Status `0` is success
					if (result?.status !== 0) {
						logger.warn('[LDAP] Failed to find bind user record');
						reject(new UnexpectedResponseError());
					}
				});
			});
		});
	}

	private async fetchUserInfo(
		baseDn: string,
		filter?: ldap.EqualityFilter,
		scope?: SearchScope,
	): Promise<UserInfo | undefined> { // bb-out-of-scope: #619 LDAP login
		let { firstNameAttribute, lastNameAttribute, mailAttribute } = this.config;

		firstNameAttribute ??= 'givenName';
		lastNameAttribute ??= 'sn';
		mailAttribute ??= 'mail';

		return new Promise((resolve, reject) => {
			// Search for the user in LDAP by filter
			this.bindClient.search(
				baseDn,
				{
					filter,
					scope,
					attributes: ['uid', firstNameAttribute, lastNameAttribute, mailAttribute, 'userAccountControl'],
				},
				(err: Error | null, res: SearchCallbackResponse) => {
					if (err) {
						reject(handleError(err));
						return;
					}

					res.on('searchEntry', (entry: SearchEntry) => {
						const object = ldapEntryToObject(entry);

						const user: UserInfo = {
							dn: entry.pojo.objectName,
							userAccountControl: Number(getEntryValue(object['userAccountControl']) ?? 0),
						};

						const firstName = getEntryValue(object[firstNameAttribute]);
						if (firstName) user.firstName = firstName;

						const lastName = getEntryValue(object[lastNameAttribute]);
						if (lastName) user.lastName = lastName;

						const email = getEntryValue(object[mailAttribute]);
						if (email) user.email = email;

						const uid = getEntryValue(object['uid']);
						if (uid) user.uid = uid;

						resolve(user);
					});

					res.on('error', (err: Error) => {
						reject(handleError(err));
					});

					res.on('end', () => {
						resolve(undefined);
					});
				},
			);
		});
	}

	private async fetchUserGroups(baseDn: string, filter?: ldap.EqualityFilter, scope?: SearchScope): Promise<string[]> { // bb-out-of-scope: #619 LDAP login
		return new Promise((resolve, reject) => {
			let userGroups: string[] = [];

			// Search for the user info in LDAP by group attribute
			this.bindClient.search(
				baseDn,
				{
					filter,
					scope,
					attributes: ['cn'],
				},
				(err: Error | null, res: SearchCallbackResponse) => {
					if (err) {
						reject(handleError(err));
						return;
					}

					res.on('searchEntry', (entry: SearchEntry) => {
						const cn = ldapEntryToObject(entry)['cn'];

						if (Array.isArray(cn)) {
							userGroups = [...userGroups, ...cn];
						} else if (cn) {
							userGroups.push(cn);
						}
					});

					res.on('error', (err: Error) => {
						reject(handleError(err));
					});

					res.on('end', () => {
						resolve(userGroups);
					});
				},
			);
		});
	}

	async getUserID(payload: Record<string, any>): Promise<string> {
		const identity = await this.getIdentity(payload, {
			purpose: 'login',
			linkUser: null,
		});

		return identity.user;
	}

	override async getIdentity(
		payload: Record<string, any>,
		options: IdentityLookupOptions,
	): Promise<UserIdentity> { // bb-out-of-scope: #619 LDAP login
		if (!payload['identifier']) {
			throw new InvalidCredentialsError();
		}

		await this.validateBindClient();

		const { userDn, userScope, userAttribute, groupDn, groupScope, groupAttribute, defaultRoleId, syncUserInfo } =
			this.config;

		const userInfo = await this.fetchUserInfo(
			userDn,
			new ldap.EqualityFilter({
				attribute: userAttribute ?? 'cn',
				value: payload['identifier'],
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
					value: groupAttribute?.toLowerCase() === 'memberuid' && userInfo.uid ? userInfo.uid : userInfo.dn,
				}),
				groupScope ?? 'one',
			);

			if (userGroups.length) {
				userRole = await this.knex
					.select('id')
					.from('directus_roles')
					.whereRaw(`LOWER(??) IN (${userGroups.map(() => '?')})`, [
						'name',
						...userGroups.map((group) => group.toLowerCase()),
					])
					.first();
			}
		}

		const updatePayload: Record<string, unknown> = {};

		// Only sync roles if the AD groups are configured
		if (groupDn) { // bb-out-of-scope: #753 provider roles
			updatePayload['role'] = userRole?.id ?? defaultRoleId ?? null;
		}

		if (syncUserInfo) {
			updatePayload['first_name'] = userInfo.firstName;
			updatePayload['last_name'] = userInfo.lastName;
			updatePayload['email'] = userInfo.email;
		}

		// A link or a register writes before the login binds: the bind proves the
		// DN is the user's first
		if (options.purpose !== 'login') {
			if (!payload['password']) {
				throw new InvalidCredentialsError();
			}

			// Point 1 A: a closed registration answers before any bind
			if (options.purpose === 'register') {
				await readOpenPublicRegistration(
					{ knex: this.knex, schema: this.schema },
					this.config['allowPublicRegistration'],
				);
			}

			await this.bindAsLimited(userInfo.dn, payload['password']);
		}

		return await resolveSsoIdentity({ knex: this.knex, schema: this.schema }, {
			logPrefix: '[LDAP]',
			provider: this.config['provider'],
			identifier: userInfo.dn,
			email: userInfo.email,
			emailVerified: false,
			emailUnverified: isEmailUnverified(this.config, undefined),
			userInfo: { ...userInfo },
			scope: null,
			updatePayload,
			createPayload: {
				provider: this.config['provider'],
				first_name: userInfo.firstName,
				last_name: userInfo.lastName,
				email: userInfo.email,
				external_identifier: userInfo.dn,
				role: userRole?.id ?? defaultRoleId,
			},
			hookMeta: {
				identifier: userInfo.dn,
				provider: this.config['provider'],
				providerPayload: { userInfo, userRole },
			},
			allowPublicRegistration: this.config['allowPublicRegistration'],
		}, options);
	}

	async verify(user: User, password?: string): Promise<void> { // bb-out-of-scope: #619 LDAP login
		if (user.identity?.kind !== this.identityKind || !password) {
			throw new InvalidCredentialsError();
		}

		await this.bindAs(user.identity.value, password);
	}

	private async bindAsLimited(userDn: string, password: string): Promise<void> { // bb-out-of-scope: #619 LDAP login
		const { auth_login_attempts: allowedAttempts } = await new SettingsService({
			knex: this.knex,
			schema: this.schema,
		}).readSingleton({ fields: ['auth_login_attempts'] });

		// No attempts setting limits no login, so no bind either
		if (allowedAttempts === null || allowedAttempts === undefined) {
			return await this.bindAs(userDn, password);
		}

		const limiterKey = `${this.config['provider']}:${userDn}`;

		bindAttemptsLimiter.points = allowedAttempts;

		try {
			await bindAttemptsLimiter.consume(limiterKey);
		}
		catch (error) {
			if (error instanceof RateLimiterRes) {
				throw new HitRateLimitError({
					limit: allowedAttempts,
					reset: new Date(Date.now() + error.msBeforeNext),
				});
			}

			throw error;
		}

		await this.bindAs(userDn, password);
		await bindAttemptsLimiter.delete(limiterKey);
	}

	private async bindAs(userDn: string, password: string | undefined): Promise<void> { // bb-out-of-scope: #619 LDAP login
		if (!password) {
			throw new InvalidCredentialsError();
		}

		return new Promise((resolve, reject) => {
			const clientConfig = typeof this.config['client'] === 'object' ? this.config['client'] : {};

			const client = ldap.createClient({
				url: this.config['clientUrl'],
				...clientConfig,
				reconnect: false,
			});

			client.on('error', (err: Error) => {
				reject(handleError(err));
			});

			client.bind(userDn, password, (err: Error | null) => {
				if (err) {
					reject(handleError(err));
				} else {
					resolve();
				}

				client.destroy();
			});
		});
	}

	override async login(user: User, payload: Record<string, any>): Promise<void> { // bb-out-of-scope: #619 LDAP login
		await this.verify(user, payload['password']);
	}

	override async refresh(user: User): Promise<void> { // bb-out-of-scope: #619 LDAP login
		await this.validateBindClient();

		if (!user.identity) {
			throw new InvalidCredentialsError();
		}

		const userInfo = await this.fetchUserInfo(user.identity.value);

		if (userInfo?.userAccountControl && userInfo.userAccountControl & INVALID_ACCOUNT_FLAGS) {
			throw new InvalidCredentialsError();
		}
	}
}

const handleError = (e: Error) => { // bb-out-of-scope: #619 LDAP login
	if (
		e instanceof ldap.InappropriateAuthenticationError ||
		e instanceof ldap.InvalidCredentialsError ||
		e instanceof ldap.InsufficientAccessRightsError
	) {
		return new InvalidCredentialsError();
	}

	return new ServiceUnavailableError({
		service: 'ldap',
		reason: `Service returned unexpected error: ${e.message}`,
	});
};

const getEntryValue = (value: string | string[] | undefined): string | undefined => { // bb-out-of-scope: #619 LDAP login
	return typeof value === 'object' ? value[0] : value;
};

// ldapjs v3's SearchEntry dropped the flat `.object` attribute map; rebuild it from
// `.pojo.attributes`, collapsing single-value attributes to a string as v2 did.
const ldapEntryToObject = (entry: SearchEntry): Record<string, string | string[] | undefined> => { // bb-out-of-scope: #619 LDAP login
	const object: Record<string, string | string[]> = {};

	for (const { type, values } of entry.pojo.attributes) {
		object[type] = values.length === 1 ? values[0]! : values;
	}

	return object;
};

export function createLDAPAuthRouter(
	provider: string,
	identityPurpose: IdentityPurpose = 'login',
): Router { // bb-out-of-scope: #619 LDAP login
	const router = Router();

	const loginSchema = Joi.object({
		identifier: Joi.string().required(),
		password: Joi.string().required(),
		mode: Joi.string().valid('cookie', 'json', 'session'),
		otp: Joi.string(),
	}).unknown();

	router.post(
		'/',
		asyncHandler(async (req, res, next) => {
			const env = useEnv();

			const accountability: Accountability = createDefaultAccountability({
				ip: getIPFromReq(req),
			});

			const userAgent = req.get('user-agent')?.substring(0, 1024);
			if (userAgent) accountability.userAgent = userAgent;

			const origin = req.get('origin');
			if (origin) accountability.origin = origin;

			const authenticationService = new AuthenticationService({
				accountability: accountability,
				schema: req.schema,
			});

			const { error } = loginSchema.validate(req.body);

			if (error) {
				throw new InvalidPayloadError({ reason: error.message });
			}

			// A link adds the identity to the session's account, and opens no session
			if (identityPurpose === 'link') {
				const timeStart = performance.now();
				let linkedIdentity: UserIdentity;

				// Point 1 A: a refused link stalls like a refused login
				try {
					linkedIdentity = await getAuthProvider(provider)
						.getIdentity(req.body, {
							purpose: 'link',
							linkUser: getLinkUser(req),
						});
				}
				catch (error) {
					await stall(env['LOGIN_STALL_TIME'], timeStart);
					throw error;
				}

				res.locals['payload'] = { data: { id: linkedIdentity.id } };

				return next();
			}

			const mode: AuthenticationMode = req.body.mode ?? 'json';

			const { accessToken, refreshToken, expires } = await authenticationService.login(provider, req.body, {
				session: mode === 'session',
				otp: req.body?.otp,
				purpose: identityPurpose,
			});

			const payload = { access_token: accessToken, expires } as {
				access_token: string;
				expires: number;
				refresh_token?: string;
			};

			if (mode === 'json') {
				payload.refresh_token = refreshToken;
			}

			if (mode === 'cookie') {
				res.cookie(
					env['REFRESH_TOKEN_COOKIE_NAME'],
					refreshToken,
					REFRESH_COOKIE_OPTIONS,
				);
			}

			if (mode === 'session') {
				res.cookie(env['SESSION_COOKIE_NAME'], accessToken, SESSION_COOKIE_OPTIONS);
			}

			res.locals['payload'] = { data: payload };

			return next();
		}),
		respond,
	);

	return router;
}
