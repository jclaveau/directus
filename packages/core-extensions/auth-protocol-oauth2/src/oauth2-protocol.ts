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
	errors,
	generators,
	Issuer,
	type Client,
	type TokenSet,
	type UserinfoResponse,
} from 'openid-client';

const DEFAULT_SCOPE = 'email';

type RoleMap = { [key: string]: string };

type ProviderAddress = { email: string; primary: boolean; verified: boolean };

function isAddressList(value: unknown): value is ProviderAddress[] {
	return Array.isArray(value)
		&& value.every((entry) => typeof entry?.email === 'string');
}

export function createOAuth2AuthProtocol(
	context: AuthProtocolContext,
): AuthProtocolConfig {
	const toProtocolError = (caughtError: any, providerName: string) => {
		if (caughtError instanceof errors.OPError) {
			if (caughtError.error === 'invalid_grant') {
				context.logger.warn(caughtError, `[oauth2:${providerName}] Invalid grant`);
				return new InvalidTokenError();
			}

			context.logger.warn(
				caughtError,
				`[oauth2:${providerName}] Unknown OP error`,
			);

			return new ServiceUnavailableError({
				service: 'oauth2',
				reason: 'Service returned unexpected response:'
					+ ` ${caughtError.error_description}`,
			});
		}
		else if (caughtError instanceof errors.RPError) {
			context.logger.warn(
				caughtError,
				`[oauth2:${providerName}] Unknown RP error`,
			);

			return new InvalidCredentialsError();
		}

		context.logger.warn(caughtError, `[oauth2:${providerName}] Unknown error`);
		return caughtError;
	};

	class OAuth2AuthProtocol extends context.auth.PasswordAuthProtocol {
		client: Client;
		providerConfig: Record<string, any>;
		roleMap: RoleMap;

		constructor(options: AuthProtocolOptions, config: Record<string, any>) {
			super(options, config);

			const {
				authorizeUrl,
				accessUrl,
				profileUrl,
				clientId,
				clientSecret,
				...additionalConfig
			} = config;

			if (
				!authorizeUrl
				|| !accessUrl
				|| !profileUrl
				|| !clientId
				|| !clientSecret
				|| !additionalConfig['provider']
			) {
				context.logger.error(
					`[oauth2:${additionalConfig['provider']}] Invalid provider config`,
				);

				throw new InvalidAuthProviderConfigError({
					provider: additionalConfig['provider'],
				});
			}

			this.providerConfig = additionalConfig;

			const roleMapping = this.providerConfig['roleMapping'];

			this.roleMap = roleMapping || {};

			// An AUTH_<P>_ROLE_MAPPING declared without its 'json:' prefix reads as
			// an array, which fails only at login; refuse it at boot instead
			if (roleMapping instanceof Array) {
				context.logger.error(
					`[oauth2:${additionalConfig['provider']}] Expected a JSON-Object as`
						+ ' role mapping, got an Array instead. Make sure you declare the'
						+ ' variable with \'json:\' prefix.',
				);

				throw new InvalidProviderError();
			}

			const { Client: ProviderClient } = new Issuer({
				authorization_endpoint: authorizeUrl,
				token_endpoint: accessUrl,
				userinfo_endpoint: profileUrl,
				issuer: additionalConfig['provider'],
			});

			const clientPrefix = `AUTH_${config['provider'].toUpperCase()}_CLIENT_`;

			this.client = new ProviderClient({
				client_id: clientId,
				client_secret: clientSecret,
				redirect_uris: context.auth.FLOW_PURPOSES.map((flowPurpose) => {
					return context.auth.toCallbackUrl(
						additionalConfig['provider'],
						flowPurpose,
					);
				}),
				response_types: ['code'],
				// CLIENT_ID and CLIENT_SECRET are client_id and client_secret above
				...context.auth.getConfigFromEnv(clientPrefix, {
					omitKey: [
						`${clientPrefix}ID`,
						`${clientPrefix}SECRET`,
					],
					type: 'underscore',
				}),
			});
		}

		generateCodeVerifier(): string {
			return generators.codeVerifier();
		}

		generateAuthUrl(
			codeVerifier: string,
			prompt: boolean,
			flowPurpose: FlowPurpose,
		): string {
			const { plainCodeChallenge } = this.providerConfig;

			try {
				const codeChallenge = plainCodeChallenge
					? codeVerifier
					: generators.codeChallenge(codeVerifier);

				return this.client.authorizationUrl({
					scope: this.providerConfig['scope'] ?? DEFAULT_SCOPE,
					access_type: 'offline',
					prompt: prompt
						? 'consent'
						: undefined,
					...(typeof this.providerConfig['params'] === 'object'
						? this.providerConfig['params']
						: {}),
					// Point 22 A: a link asks the provider for a fresh login, so the
					// identity it adds is the one logged in now; 14 A: over the params
					...((flowPurpose === 'link' || flowPurpose === 'reauthenticate')
						&& { prompt: 'login' }),
					redirect_uri: context.auth.toCallbackUrl(
						this.providerConfig['provider'],
						flowPurpose,
					),
					code_challenge: codeChallenge,
					code_challenge_method: plainCodeChallenge
						? 'plain'
						: 'S256',
					// Some providers require state even with PKCE
					state: codeChallenge,
				});
			}
			catch (caughtError) {
				throw toProtocolError(caughtError, this.providerConfig['provider']);
			}
		}

		override async getIdentity(
			payload: Record<string, any>,
			options: IdentityLookupOptions,
		): Promise<UserIdentity> {
			if (!payload['code'] || !payload['codeVerifier'] || !payload['state']) {
				context.logger.warn(
					`[oauth2:${this.providerConfig['provider']}] No code, codeVerifier`
						+ ' or state in payload',
				);

				throw new InvalidCredentialsError();
			}

			const { plainCodeChallenge } = this.providerConfig;

			let tokenSet: TokenSet;
			let profileClaims: UserinfoResponse;

			try {
				tokenSet = await this.client.oauthCallback(
					context.auth.toCallbackUrl(
						this.providerConfig['provider'],
						options.purpose,
					),
					{ code: payload['code'], state: payload['state'] },
					{
						code_verifier: payload['codeVerifier'],
						state: plainCodeChallenge
							? payload['codeVerifier']
							: generators.codeChallenge(payload['codeVerifier']),
					},
				);

				profileClaims = await this.client.userinfo(tokenSet.access_token!);
			}
			catch (caughtError) {
				throw toProtocolError(caughtError, this.providerConfig['provider']);
			}

			const { emailsUrl } = this.providerConfig;

			const contactAddress = emailsUrl
				? await this.fetchContactAddress(emailsUrl, tokenSet.access_token!)
				: null;

			let mappedRole = this.providerConfig['defaultRoleId'];

			const groupClaimName: string = this.providerConfig['groupClaimName']
				?? 'groups';

			const groupClaim = profileClaims[groupClaimName];

			let groupNames: unknown[] = [];

			if (groupClaim) {
				groupNames = typeof groupClaim === 'string'
					? groupClaim.split(',')
					: [groupClaim].flat();
			}

			if (groupNames.length > 0) {
				for (const groupName in this.roleMap) {
					if (groupNames.includes(groupName)) {
						// A mapped group overrides the default role
						mappedRole = this.roleMap[groupName];
						break;
					}
				}
			}
			else if (Object.keys(this.roleMap).length > 0) {
				context.logger.debug(
					`[oauth2:${this.providerConfig['provider']}] Configured group claim`
						+ ` with name "${groupClaimName}" does not exist or is empty.`,
				);
			}

			// Flattened to support dot indexes
			const userInfo = flatten(profileClaims) as Record<string, unknown>;

			const {
				provider: providerName,
				emailKey,
				identifierKey,
				allowPublicRegistration,
				syncUserInfo,
			} = this.providerConfig;

			const emailVerifiedKey: string | undefined = this.providerConfig[
				'emailVerifiedKey'
			];

			const claimedEmail = userInfo[emailKey ?? 'email']
				? String(userInfo[emailKey ?? 'email'])
				: undefined;

			// 182 A: the profile's email says nothing of its verification there
			const profileEmail = emailsUrl
				? contactAddress?.email
				: claimedEmail;

			// Falls back to the email when the identifier key finds nothing
			const profileIdentifier = userInfo[identifierKey]
				? String(userInfo[identifierKey])
				: profileEmail;

			if (!profileIdentifier) {
				context.logger.warn(
					`[oauth2:${providerName}] Failed to find user identifier for provider`
						+ ` "${providerName}"`,
				);

				throw new InvalidCredentialsError();
			}

			const userPayload = {
				provider: providerName,
				first_name: userInfo[this.providerConfig['firstNameKey']],
				last_name: userInfo[this.providerConfig['lastNameKey']],
				email: profileEmail,
				external_identifier: profileIdentifier,
				role: mappedRole,
				auth_data: tokenSet.refresh_token
					&& JSON.stringify({ refreshToken: tokenSet.refresh_token }),
			};

			const profileVerifiedClaim = emailVerifiedKey === undefined
				? undefined
				: userInfo[emailVerifiedKey];

			const emailVerifiedClaim = emailsUrl
				? contactAddress?.verified
				: profileVerifiedClaim;

			const updatePayload: Record<string, unknown> = {
				auth_data: userPayload.auth_data,
			};

			// For the `auth.update` hook: a login never writes the role
			if (this.providerConfig['roleMapping']) {
				updatePayload['role'] = mappedRole;
			}

			// The email too reaches the `auth.update` hook only, never the account's
			// addresses
			if (syncUserInfo) {
				updatePayload['first_name'] = userPayload.first_name;
				updatePayload['last_name'] = userPayload.last_name;
				updatePayload['email'] = userPayload.email;
			}

			return await context.auth.resolveSsoIdentity(
				{ knex: this.knex, schema: this.schema },
				{
					logPrefix: `[oauth2:${providerName}]`,
					provider: providerName,
					identifier: profileIdentifier,
					email: profileEmail,
					requireVerifiedEmail:
						this.providerConfig['requireVerifiedEmail'] !== false,
					emailVerifiedClaim,
					userInfo,
					scope: tokenSet.scope ?? this.providerConfig['scope'] ?? DEFAULT_SCOPE,
					updatePayload,
					createPayload: userPayload,
					hookMeta: {
						identifier: profileIdentifier,
						provider: this.providerConfig['provider'],
						providerPayload: {
							accessToken: tokenSet.access_token,
							idToken: tokenSet.id_token,
							userInfo,
						},
					},
					allowPublicRegistration,
				},
				options,
			);
		}

		/**
		 * 182 A: the primary address of `AUTH_<P>_EMAILS_URL`, GitHub's
		 * `/user/emails`. Null when the user shares none, or only GitHub's
		 * no-reply one, which receives no mail.
		 */
		private async fetchContactAddress(
			emailsUrl: string,
			accessToken: string,
		): Promise<ProviderAddress | null> {
			const providerName: string = this.providerConfig['provider'];

			let emailsResponse: Awaited<ReturnType<Client['requestResource']>>;

			try {
				emailsResponse = await this.client.requestResource(
					emailsUrl,
					accessToken,
					{ headers: { Accept: 'application/json' } },
				);
			}
			catch (caughtError) {
				throw toProtocolError(caughtError, providerName);
			}

			const { statusCode = 0, body } = emailsResponse;

			// GitHub answers 404 to a token without the `user:email` scope
			if ([401, 403, 404].includes(statusCode)) {
				context.logger.warn(
					`[oauth2:${providerName}] ${JSON.stringify(emailsUrl)} refused the`
						+ ` addresses with a ${statusCode}`,
				);

				return null;
			}

			if (statusCode !== 200) {
				throw new ServiceUnavailableError({
					service: 'oauth2',
					reason: `${JSON.stringify(emailsUrl)} answered ${statusCode}`,
				});
			}

			let providerAddresses: unknown;

			try {
				providerAddresses = JSON.parse(String(body));
			}
			catch {
				providerAddresses = undefined;
			}

			if (!isAddressList(providerAddresses)) {
				throw new ServiceUnavailableError({
					service: 'oauth2',
					reason: `${JSON.stringify(emailsUrl)} answered no address list`,
				});
			}

			return providerAddresses.find(({ email, primary }) => {
				return primary
					&& !email.toLowerCase().endsWith('@users.noreply.github.com');
			}) ?? null;
		}

		override async login(user: User): Promise<void> {
			return this.refresh(user);
		}

		override async refresh(user: User): Promise<void> {
			let authData = user.identity?.auth_data as Record<string, any> | null;

			if (typeof authData === 'string') {
				try {
					// The reviver drops `__proto__` keys against prototype pollution
					authData = JSON.parse(authData, (dataKey, dataValue) => {
						return dataKey === '__proto__'
							? undefined
							: dataValue;
					});
				}
				catch {
					context.logger.warn(
						`[oauth2:${this.providerConfig['provider']}] Session data isn't`
							+ ` valid JSON: ${authData}`,
					);
				}
			}

			if (authData?.['refreshToken']) {
				try {
					const tokenSet = await this.client.refresh(authData['refreshToken']);

					// Stores the refresh token the provider rotated, if it did
					if (tokenSet.refresh_token && user.identity) {
						await context.auth.updateIdentityAuthData(
							{ knex: this.knex, schema: this.schema },
							user.identity.id,
							JSON.stringify({ refreshToken: tokenSet.refresh_token }),
						);
					}
				}
				catch (caughtError) {
					throw toProtocolError(caughtError, this.providerConfig['provider']);
				}
			}
		}
	}

	return {
		protocolClass: OAuth2AuthProtocol,
		createRouter: (providerName, flowPurpose) => {
			return context.auth.createSsoAuthRouter(
				providerName,
				'oauth2',
				flowPurpose,
			);
		},
	};
}
