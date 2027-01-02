import {
	InvalidAuthProviderConfigError,
	InvalidCredentialsError,
} from '@directus/errors';
import type {
	AuthProtocolConfig,
	AuthProtocolContext,
	AuthProtocolOptions,
	FlowPurpose,
	IdentityLookupOptions,
	SsoPrompt,
	User,
	UserIdentity,
} from '@directus/extensions-sdk/scalabus';
import {
	readMappedRole,
	readRoleMap,
	refreshStoredToken,
	toPromptParams,
	toProtocolError,
	toUpdatePayload,
	type RoleMap,
} from '@scalabus/auth-openid-client';
import { flatten } from 'flat';
import {
	custom,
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

	class OpenIDAuthProtocol extends authKit.PasswordAuthProtocol {
		client: null | Client;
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

			this.config = config;
			this.roleMap = readRoleMap(config, 'openid', logger);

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

			const providerIssuer = await Issuer.discover(issuerUrl);

			if (
				!(providerIssuer.metadata['response_types_supported'] as string[] | undefined)
					?.includes('code')
			) {
				logger.error(
					`[openid:${provider}] OpenID provider does not support required`
						+ ' code flow',
				);

				throw new InvalidAuthProviderConfigError({ provider });
			}

			const openidClient = new providerIssuer.Client(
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
				openidClient[custom.http_options] = (_url, httpOptions) => {
					return {
						...httpOptions,
						...clientHttpOptions,
					};
				};
			}

			this.client = openidClient;

			return openidClient;
		}

		generateCodeVerifier(): string {
			return generators.codeVerifier();
		}

		async generateAuthUrl(
			codeVerifier: string,
			prompt: SsoPrompt = false,
			flowPurpose: FlowPurpose = 'login',
			loginHint?: string,
		): Promise<string> {
			const { plainCodeChallenge } = this.config;

			try {
				const openidClient = await this.getClient();

				const codeChallenge = plainCodeChallenge
					? codeVerifier
					: generators.codeChallenge(codeVerifier);

				return openidClient.authorizationUrl({
					scope: this.config['scope'] ?? DEFAULT_SCOPE,
					access_type: 'offline',
					...(typeof this.config['params'] === 'object'
						? this.config['params']
						: {}),
					// 92 2 A: a start's prompt wins over the params' own
					...toPromptParams(prompt, loginHint),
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
				throw toProtocolError(
					caughtError,
					'openid',
					this.config['provider'],
					logger,
				);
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
				const openidClient = await this.getClient();

				const codeChallenge = plainCodeChallenge
					? payload['codeVerifier']
					: generators.codeChallenge(payload['codeVerifier']);

				tokenSet = await openidClient.callback(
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

				// 454 A: given the token set, openid-client refuses a userinfo
				// answering another subject than the ID token's; 466 A: it would
				// send the token_type the provider answered, which may not be
				// the Bearer its userinfo takes
				if (openidClient.issuer.metadata['userinfo_endpoint']) {
					userInfo = mergeUserinfoClaims(
						idTokenClaims,
						await openidClient.userinfo(tokenSet, { tokenType: 'Bearer' }),
					);
				}
			}
			catch (caughtError) {
				throw toProtocolError(
					caughtError,
					'openid',
					this.config['provider'],
					logger,
				);
			}

			const mappedRole = readMappedRole(
				userInfo,
				this.config,
				this.roleMap,
				'openid',
				logger,
			);

			// Flatten response to support dot indexes
			const flatUserInfo = flatten(userInfo) as Record<string, unknown>;

			const {
				provider,
				identifierKey,
				allowPublicRegistration,
			} = this.config;

			const claimEmail = flatUserInfo['email']
				? String(flatUserInfo['email'])
				: undefined;

			const identifierClaim = flatUserInfo[identifierKey ?? 'sub'];

			// Fallback to email if explicit identifier not found
			const claimIdentifier = identifierClaim
				? String(identifierClaim)
				: claimEmail;

			if (!claimIdentifier) {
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
				email: claimEmail,
				external_identifier: claimIdentifier,
				role: mappedRole,
				auth_data: tokenSet.refresh_token
					&& JSON.stringify({ refreshToken: tokenSet.refresh_token }),
			};

			return await authKit.resolveSsoIdentity(
				{ knex: this.knex, schema: this.schema },
				{
					logPrefix: `[openid:${provider}]`,
					provider,
					identifier: claimIdentifier,
					email: claimEmail,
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
					updatePayload: toUpdatePayload(userPayload, this.config),
					createPayload: userPayload,
					hookMeta: {
						identifier: claimIdentifier,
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
			await refreshStoredToken(user, {
				context,
				dbOptions: { knex: this.knex, schema: this.schema },
				protocolName: 'openid',
				providerName: this.config['provider'],
				readClient: () => this.getClient(),
			});
		}
	}

	return {
		protocolClass: OpenIDAuthProtocol,
		createRouter: (providerName, flowPurpose) => {
			return authKit.createSsoAuthRouter(providerName, 'openid', flowPurpose);
		},
	};
}
