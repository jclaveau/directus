import {
	InvalidAuthProviderConfigError,
	InvalidCredentialsError,
	InvalidProviderError,
	InvalidTokenError,
	ServiceUnavailableError,
} from '@directus/errors';
import type {
	AuthProtocolConfig,
	AuthProtocolContext,
	AuthProtocolOptions,
	FlowPurpose,
	IdentityLookupOptions,
	User,
	UserIdentity,
} from '@directus/extensions-sdk/scalabus';
import { flatten } from 'flat';
import {
	custom,
	errors,
	generators,
	Issuer,
	type Client,
} from 'openid-client';

const DEFAULT_SCOPE = 'openid profile email';

/** 154 A: what an ID token says of itself, not of the person; stale once stored */
const ID_TOKEN_OWN_CLAIMS = new Set([
	'iss',
	'aud',
	'azp',
	'exp',
	'iat',
	'nbf',
	'auth_time',
	'nonce',
	'acr',
	'amr',
	'at_hash',
	'c_hash',
	'sid',
	'jti',
]);

type RoleMap = Record<string, string>;

/**
 * `email_verified` speaks of the `email` beside it: an ID token's says nothing of
 * another address the userinfo endpoint answers.
 */
function mergeUserinfoClaims(
	idTokenClaims: Record<string, unknown>,
	userinfoClaims: Record<string, unknown>,
): Record<string, unknown> {
	const { email_verified: emailVerified, ...otherClaims } = idTokenClaims;

	const answersAnotherEmail = userinfoClaims['email'] !== undefined
		&& String(userinfoClaims['email']).toLowerCase()
		!== String(idTokenClaims['email']).toLowerCase();

	return {
		...otherClaims,
		...(
			!answersAnotherEmail
			&& emailVerified !== undefined
			&& { email_verified: emailVerified }
		),
		...userinfoClaims,
	};
}

export function createOpenIDAuthProtocol(
	context: AuthProtocolContext,
): AuthProtocolConfig {
	const { auth: authKit, logger } = context;

	const handleError = (caughtError: any, providerName: string) => {
		if (caughtError instanceof errors.OPError) {
			if (caughtError.error === 'invalid_grant') {
				logger.warn(caughtError, `[openid:${providerName}] Invalid grant`);
				return new InvalidTokenError();
			}

			logger.warn(caughtError, `[openid:${providerName}] Unknown OP error`);

			return new ServiceUnavailableError({
				service: 'openid',
				reason: 'Service returned unexpected response: '
					.concat(caughtError.error_description),
			});
		}
		else if (caughtError instanceof errors.RPError) {
			logger.warn(caughtError, `[openid:${providerName}] Unknown RP error`);
			return new InvalidCredentialsError();
		}

		logger.warn(caughtError, `[openid:${providerName}] Unknown error`);
		return caughtError;
	};

	class OpenIDAuthProtocol extends authKit.PasswordAuthProtocol {
		client: null | Client;
		redirectUrl: string;
		config: Record<string, any>;
		roleMap: RoleMap;

		constructor(options: AuthProtocolOptions, config: Record<string, any>) {
			super(options, config);

			const {
				issuerUrl,
				clientId,
				clientSecret,
				clientPrivateKeys,
				clientTokenEndpointAuthMethod,
				provider,
				issuerDiscoveryMustSucceed,
			} = config;

			const isPrivateKeyJwtAuthMethod
				= clientTokenEndpointAuthMethod === 'private_key_jwt';

			const hasClientCredential = clientSecret
				|| (isPrivateKeyJwtAuthMethod && clientPrivateKeys);

			if (!issuerUrl || !clientId || !hasClientCredential || !provider) {
				logger.error(`[openid:${provider}] Invalid provider config`);
				throw new InvalidAuthProviderConfigError({ provider });
			}

			this.redirectUrl = authKit.toCallbackUrl(provider, 'login');
			this.config = config;
			this.roleMap = {};

			const roleMapping = this.config['roleMapping'];

			if (roleMapping) {
				this.roleMap = roleMapping;
			}

			// An array, not an object, when AUTH_<provider>_ROLE_MAPPING misses its
			// 'json:' prefix: fail at boot rather than at each login
			if (roleMapping instanceof Array) {
				logger.error(
					`[openid:${provider}] Expected a JSON-Object as role mapping, got an`
						+ ' Array instead. Make sure you declare the variable with'
						+ ' \'json:\' prefix.',
				);

				throw new InvalidProviderError();
			}

			this.client = null;

			this.getClient().catch((discoveryError) => {
				logger.error(
					discoveryError,
					`[openid:${provider}] Failed to fetch provider config`,
				);

				if (issuerDiscoveryMustSucceed !== false) {
					logger.error(
						`[openid:${provider}]`
							+ ` AUTH_${provider.toUpperCase()}_ISSUER_DISCOVERY_MUST_SUCCEED`
							+ ' is enabled and discovery failed, exiting',
					);

					process.exit(1);
				}
			});
		}

		private async getClient() {
			if (this.client) {
				return this.client;
			}

			const {
				issuerUrl,
				clientId,
				clientSecret,
				clientPrivateKeys,
				clientTokenEndpointAuthMethod,
				provider,
			} = this.config;

			const isPrivateKeyJwtAuthMethod
				= clientTokenEndpointAuthMethod === 'private_key_jwt';

			const envPrefix = `AUTH_${provider.toUpperCase()}`;

			const clientHttpOptions = authKit.getConfigFromEnv(
				`${envPrefix}_CLIENT_HTTP_`,
			);

			if (clientHttpOptions) {
				Issuer[custom.http_options] = (_url, httpOptions) => {
					return {
						...httpOptions,
						...clientHttpOptions,
					};
				};
			}

			const issuer = await Issuer.discover(issuerUrl);

			if (
				!(issuer.metadata['response_types_supported'] as string[] | undefined)
					?.includes('code')
			) {
				logger.error(
					`[openid:${provider}] OpenID provider does not support required`
						+ ' code flow',
				);

				throw new InvalidAuthProviderConfigError({ provider });
			}

			const client = new issuer.Client(
				{
					client_id: clientId,
					...(!isPrivateKeyJwtAuthMethod && { client_secret: clientSecret }),
					redirect_uris: authKit.FLOW_PURPOSES.map((flowPurpose) => {
						return authKit.toCallbackUrl(this.config['provider'], flowPurpose);
					}),
					response_types: ['code'],
					// CLIENT_ID, CLIENT_SECRET and CLIENT_PRIVATE_KEYS are passed directly
					...authKit.getConfigFromEnv(`${envPrefix}_CLIENT_`, {
						omitKey: [
							`${envPrefix}_CLIENT_ID`,
							`${envPrefix}_CLIENT_SECRET`,
							`${envPrefix}_CLIENT_PRIVATE_KEYS`,
						],
						omitPrefix: [`${envPrefix}_CLIENT_HTTP_`],
						type: 'underscore',
					}),
				},
				isPrivateKeyJwtAuthMethod
					? { keys: clientPrivateKeys }
					: undefined,
			);

			if (clientHttpOptions) {
				client[custom.http_options] = (_url, httpOptions) => {
					return {
						...httpOptions,
						...clientHttpOptions,
					};
				};
			}

			this.client = client;

			return client;
		}

		generateCodeVerifier(): string {
			return generators.codeVerifier();
		}

		async generateAuthUrl(
			codeVerifier: string,
			prompt = false,
			flowPurpose: FlowPurpose = 'login',
		): Promise<string> {
			const { plainCodeChallenge } = this.config;

			try {
				const client = await this.getClient();

				const codeChallenge = plainCodeChallenge
					? codeVerifier
					: generators.codeChallenge(codeVerifier);

				return client.authorizationUrl({
					scope: this.config['scope'] ?? DEFAULT_SCOPE,
					access_type: 'offline',
					prompt: prompt
						? 'consent'
						: undefined,
					...(typeof this.config['params'] === 'object'
						? this.config['params']
						: {}),
					// Point 22 A: a link asks the provider for a fresh login, so the
					// identity it adds is the one logged in now; 14 A: over the params
					...(flowPurpose === 'link' && { prompt: 'login' }),
					// 156 A: a proof asks for a fresh login, `auth_time` telling when
					...(flowPurpose === 'reauthenticate'
						&& { prompt: 'login', max_age: 0 }),
					redirect_uri: authKit.toCallbackUrl(
						this.config['provider'],
						flowPurpose,
					),
					code_challenge: codeChallenge,
					code_challenge_method: plainCodeChallenge
						? 'plain'
						: 'S256',
					// Some providers require state even with PKCE
					state: codeChallenge,
					nonce: codeChallenge,
				});
			}
			catch (caughtError) {
				throw handleError(caughtError, this.config['provider']);
			}
		}

		override async getIdentity(
			payload: Record<string, any>,
			options: IdentityLookupOptions,
		): Promise<UserIdentity> {
			if (!payload['code'] || !payload['codeVerifier'] || !payload['state']) {
				logger.warn(
					`[openid:${this.config['provider']}] No code, codeVerifier or state`
						+ ' in payload',
				);

				throw new InvalidCredentialsError();
			}

			const { plainCodeChallenge } = this.config;

			let tokenSet;
			let idTokenClaims;
			let userInfo;

			try {
				const client = await this.getClient();

				const codeChallenge = plainCodeChallenge
					? payload['codeVerifier']
					: generators.codeChallenge(payload['codeVerifier']);

				tokenSet = await client.callback(
					authKit.toCallbackUrl(this.config['provider'], options.purpose),
					{
						code: payload['code'],
						state: payload['state'],
						iss: payload['iss'],
					},
					{
						code_verifier: payload['codeVerifier'],
						state: codeChallenge,
						nonce: codeChallenge,
					},
				);

				idTokenClaims = tokenSet.claims();
				userInfo = idTokenClaims;

				if (client.issuer.metadata['userinfo_endpoint']) {
					userInfo = mergeUserinfoClaims(
						idTokenClaims,
						await client.userinfo(tokenSet.access_token!),
					);
				}
			}
			catch (caughtError) {
				throw handleError(caughtError, this.config['provider']);
			}

			let role = this.config['defaultRoleId'];

			const groupClaimName: string = this.config['groupClaimName']
				?? 'groups';

			const groupClaim = userInfo[groupClaimName];
			let userGroups: unknown[] = [];

			if (Array.isArray(groupClaim)) {
				userGroups = groupClaim;
			}
			else if (typeof groupClaim === 'string' && groupClaim) {
				userGroups = groupClaim.split(',');
			}
			else if (groupClaim) {
				userGroups = [groupClaim];
			}

			if (userGroups.length > 0) {
				const mappedGroup = Object.keys(this.roleMap)
					.find((groupName) => {
						return userGroups.includes(groupName);
					});

				if (mappedGroup !== undefined) {
					role = this.roleMap[mappedGroup];
				}
			}
			else if (Object.keys(this.roleMap).length > 0) {
				logger.debug(
					`[openid:${this.config['provider']}] Configured group claim with`
						+ ` name "${groupClaimName}" does not exist or is empty.`,
				);
			}

			// Flatten response to support dot indexes
			const flatUserInfo = flatten(userInfo) as Record<string, unknown>;

			const {
				provider,
				identifierKey,
				allowPublicRegistration,
				syncUserInfo,
			} = this.config;

			const email = flatUserInfo['email']
				? String(flatUserInfo['email'])
				: undefined;

			const identifierClaim = flatUserInfo[identifierKey ?? 'sub'];

			// Fallback to email if explicit identifier not found
			const identifier = identifierClaim
				? String(identifierClaim)
				: email;

			if (!identifier) {
				logger.warn(
					`[openid:${provider}] Failed to find user identifier for provider`
						+ ` "${provider}"`,
				);

				throw new InvalidCredentialsError();
			}

			const userPayload = {
				provider,
				first_name: flatUserInfo['given_name'],
				last_name: flatUserInfo['family_name'],
				email: email,
				external_identifier: identifier,
				role: role,
				auth_data: tokenSet.refresh_token
					&& JSON.stringify({ refreshToken: tokenSet.refresh_token }),
			};

			const updatePayload: Record<string, unknown> = {
				auth_data: userPayload.auth_data,
			};

			// For the `auth.update` hook: a login never writes the role
			if (this.config['roleMapping']) {
				updatePayload['role'] = role;
			}

			// The email too reaches the `auth.update` hook only, never the account's
			// addresses
			if (syncUserInfo) {
				updatePayload['first_name'] = userPayload.first_name;
				updatePayload['last_name'] = userPayload.last_name;
				updatePayload['email'] = userPayload.email;
			}

			return await authKit.resolveSsoIdentity(
				{ knex: this.knex, schema: this.schema },
				{
					logPrefix: `[openid:${provider}]`,
					provider,
					identifier,
					email,
					requireVerifiedEmail: this.config['requireVerifiedEmail'] !== false,
					emailVerifiedClaim: flatUserInfo['email_verified'],
					// From the signed ID token: the userinfo answer says nothing of when
					// the login behind this code took place
					...(typeof idTokenClaims['auth_time'] === 'number'
						&& { authTime: idTokenClaims['auth_time'] }),
					// 154 A: the hook below still gets every claim
					userInfo: flatten(Object.fromEntries(
						Object.entries(userInfo).filter(([claimName]) => {
							return !ID_TOKEN_OWN_CLAIMS.has(claimName);
						}),
					)),
					scope: tokenSet.scope ?? this.config['scope'] ?? DEFAULT_SCOPE,
					updatePayload,
					createPayload: userPayload,
					hookMeta: {
						identifier,
						provider: this.config['provider'],
						providerPayload: {
							accessToken: tokenSet.access_token,
							idToken: tokenSet.id_token,
							userInfo: flatUserInfo,
						},
					},
					allowPublicRegistration,
				},
				options,
			);
		}

		override async login(user: User): Promise<void> {
			return this.refresh(user);
		}

		override async refresh(user: User): Promise<void> {
			let authData = user.identity?.auth_data as Record<string, any> | null;

			if (typeof authData === 'string') {
				try {
					// Drops `__proto__` keys, against prototype pollution
					authData = JSON.parse(authData, (jsonKey, jsonValue) => {
						return jsonKey === '__proto__'
							? undefined
							: jsonValue;
					});
				}
				catch {
					logger.warn(
						`[openid:${this.config['provider']}] Session data isn't valid`
							+ ` JSON: ${authData}`,
					);
				}
			}

			if (!authData?.['refreshToken']) {
				return;
			}

			try {
				const client = await this.getClient();
				const tokenSet = await client.refresh(authData['refreshToken']);

				// Update user refreshToken if provided
				if (tokenSet.refresh_token && user.identity) {
					await authKit.updateIdentityAuthData(
						{ knex: this.knex, schema: this.schema },
						user.identity.id,
						JSON.stringify({ refreshToken: tokenSet.refresh_token }),
					);
				}
			}
			catch (caughtError) {
				throw handleError(caughtError, this.config['provider']);
			}
		}
	}

	return {
		protocolClass: OpenIDAuthProtocol,
		createRouter: (providerName, flowPurpose) => {
			return authKit.createSsoAuthRouter(providerName, 'openid', flowPurpose);
		},
	};
}
