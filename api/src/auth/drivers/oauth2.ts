import { useEnv } from '@directus/env';
import {
	ErrorCode,
	InvalidCredentialsError,
	InvalidPayloadError,
	InvalidProviderConfigError,
	InvalidProviderError,
	InvalidTokenError,
	isDirectusError,
	ServiceUnavailableError,
} from '@directus/errors';
import type { Accountability } from '@directus/types';
import { oneLine, parseJSON, toArray } from '@directus/utils';
import express, { Router, type Response } from 'express';
import { flatten } from 'flat';
import jwt from 'jsonwebtoken';
import type { Client } from 'openid-client';
import { errors, generators, Issuer } from 'openid-client';
import { getAuthProvider } from '../../auth.js';
import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from '../../constants.js';
import { useLogger } from '../../logger/index.js';
import { respond } from '../../middleware/respond.js';
import { createDefaultAccountability } from '../../permissions/utils/create-default-accountability.js';
import { AuthenticationService } from '../../services/authentication.js';
import { UsersService } from '../../services/users.js';
import type {
	AuthData,
	AuthDriverOptions,
	IdentityLookupOptions,
	IdentityPurpose,
	User,
	UserIdentity,
} from '../../types/index.js';
import type { RoleMap } from '../../types/rolemap.js';
import asyncHandler from '../../utils/async-handler.js';
import { getConfigFromEnv } from '../../utils/get-config-from-env.js';
import { getIPFromReq } from '../../utils/get-ip-from-req.js';
import { getSecret } from '../../utils/get-secret.js';
import { isLoginRedirectAllowed } from '../../utils/is-login-redirect-allowed.js';
import { verifyJWT } from '../../utils/jwt.js';
import { LocalAuthDriver } from './local.js';
import { getLinkUser } from '../utils/link-user.js';
import {
	resolveSsoIdentity,
	updateIdentityAuthData,
} from '../utils/sso-identity.js';
import {
	IDENTITY_PURPOSES,
	toCallbackUrl,
	toFlowCookieName,
} from '../utils/sso-purpose.js';
import { isEmailUnverified, isEmailVouched } from '../utils/verified-email.js';

const DEFAULT_SCOPE = 'email';

export class OAuth2AuthDriver extends LocalAuthDriver {
	client: Client;
	redirectUrl: string;
	usersService: UsersService;
	config: Record<string, any>;
	roleMap: RoleMap;

	constructor(options: AuthDriverOptions, config: Record<string, any>) { // bb-out-of-scope: #622 OAuth2 login
		super(options, config);

		const logger = useLogger();

		const { authorizeUrl, accessUrl, profileUrl, clientId, clientSecret, ...additionalConfig } = config;

		if (!authorizeUrl || !accessUrl || !profileUrl || !clientId || !clientSecret || !additionalConfig['provider']) {
			logger.error('Invalid provider config');
			throw new InvalidProviderConfigError({ provider: additionalConfig['provider'] });
		}

		this.redirectUrl = toCallbackUrl(additionalConfig['provider'], 'login');
		this.usersService = new UsersService({ knex: this.knex, schema: this.schema });
		this.config = additionalConfig;

		this.roleMap = {};

		const roleMapping = this.config['roleMapping'];

		if (roleMapping) {
			this.roleMap = roleMapping;
		}

		// role mapping will fail on login if AUTH_<provider>_ROLE_MAPPING is an array instead of an object.
		// This happens if the 'json:' prefix is missing from the variable declaration. To save the user from exhaustive debugging, we'll try to fail early here.
		if (roleMapping instanceof Array) {
			logger.error(
				"[OAuth2] Expected a JSON-Object as role mapping, got an Array instead. Make sure you declare the variable with 'json:' prefix.",
			);

			throw new InvalidProviderError();
		}

		const issuer = new Issuer({
			authorization_endpoint: authorizeUrl,
			token_endpoint: accessUrl,
			userinfo_endpoint: profileUrl,
			issuer: additionalConfig['provider'],
		});

		// extract client overrides/options excluding CLIENT_ID and CLIENT_SECRET as they are passed directly
		const clientOptionsOverrides = getConfigFromEnv(`AUTH_${config['provider'].toUpperCase()}_CLIENT_`, {
			omitKey: [
				`AUTH_${config['provider'].toUpperCase()}_CLIENT_ID`,
				`AUTH_${config['provider'].toUpperCase()}_CLIENT_SECRET`,
			],
			type: 'underscore',
		});

		this.client = new issuer.Client({
			client_id: clientId,
			client_secret: clientSecret,
			redirect_uris: IDENTITY_PURPOSES.map((identityPurpose) => {
				return toCallbackUrl(additionalConfig['provider'], identityPurpose);
			}),
			response_types: ['code'],
			...clientOptionsOverrides,
		});
	}

	generateCodeVerifier(): string {
		return generators.codeVerifier();
	}

	generateAuthUrl(
		codeVerifier: string,
		prompt = false,
		identityPurpose: IdentityPurpose = 'login',
	): string { // bb-out-of-scope: #622 OAuth2 login
		const { plainCodeChallenge } = this.config;

		try {
			const codeChallenge = plainCodeChallenge ? codeVerifier : generators.codeChallenge(codeVerifier);
			const paramsConfig = typeof this.config['params'] === 'object' ? this.config['params'] : {};

			return this.client.authorizationUrl({
				scope: this.config['scope'] ?? DEFAULT_SCOPE,
				access_type: 'offline',
				prompt: toPromptParam(prompt, identityPurpose),
				...paramsConfig,
				redirect_uri: toCallbackUrl(this.config['provider'], identityPurpose),
				code_challenge: codeChallenge,
				code_challenge_method: plainCodeChallenge ? 'plain' : 'S256',
				// Some providers require state even with PKCE
				state: codeChallenge,
			});
		} catch (e) {
			throw handleError(e);
		}
	}

	override async getUserID(payload: Record<string, any>): Promise<string> {
		const identity = await this.getIdentity(payload, {
			purpose: 'login',
			linkUser: null,
		});

		return identity.user;
	}

	override async getIdentity(
		payload: Record<string, any>,
		options: IdentityLookupOptions,
	): Promise<UserIdentity> { // bb-out-of-scope: #622 OAuth2 login
		const logger = useLogger();

		if (!payload['code'] || !payload['codeVerifier'] || !payload['state']) {
			logger.warn('[OAuth2] No code, codeVerifier or state in payload');
			throw new InvalidCredentialsError();
		}

		const { plainCodeChallenge } = this.config;

		let tokenSet;
		let userInfo;

		try {
			const codeChallenge = plainCodeChallenge
				? payload['codeVerifier']
				: generators.codeChallenge(payload['codeVerifier']);

			tokenSet = await this.client.oauthCallback(
				toCallbackUrl(this.config['provider'], options.purpose),
				{ code: payload['code'], state: payload['state'] },
				{ code_verifier: payload['codeVerifier'], state: codeChallenge },
			);

			userInfo = await this.client.userinfo(tokenSet.access_token!);
		} catch (e) {
			throw handleError(e);
		}

		let role = this.config['defaultRoleId'];
		const groupClaimName: string = this.config['groupClaimName'] ?? 'groups';
		const groups = userInfo[groupClaimName] ? toArray(userInfo[groupClaimName]) : [];

		if (groups.length > 0) { // bb-out-of-scope: #753 provider roles
			for (const key in this.roleMap) {
				if (groups.includes(key)) {
					// Overwrite default role if user is member of a group specified in roleMap
					role = this.roleMap[key];
					break;
				}
			}
		} else if (Object.keys(this.roleMap).length > 0) {
			logger.debug(`[OAuth2] Configured group claim with name "${groupClaimName}" does not exist or is empty.`);
		}

		// Flatten response to support dot indexes
		userInfo = flatten(userInfo) as Record<string, unknown>;

		const { provider, emailKey, identifierKey, allowPublicRegistration, syncUserInfo } = this.config;
		const emailVerifiedKey: string | undefined = this.config['emailVerifiedKey'];

		const email = userInfo[emailKey ?? 'email'] ? String(userInfo[emailKey ?? 'email']) : undefined;
		// Fallback to email if explicit identifier not found
		const identifier = userInfo[identifierKey] ? String(userInfo[identifierKey]) : email;

		if (!identifier) {
			logger.warn(`[OAuth2] Failed to find user identifier for provider "${provider}"`);
			throw new InvalidCredentialsError();
		}

		const userPayload = {
			provider,
			first_name: userInfo[this.config['firstNameKey']],
			last_name: userInfo[this.config['lastNameKey']],
			email: email,
			external_identifier: identifier,
			role: role,
			auth_data: tokenSet.refresh_token && JSON.stringify({ refreshToken: tokenSet.refresh_token }),
		};

		// No email, nothing to verify: the account holds the SSO identity (8E)
		const emailUnverified = email !== undefined && isEmailUnverified(
			this.config,
			emailVerifiedKey === undefined
				? undefined
				: userInfo[emailVerifiedKey],
		);

		// The email stands in for the identifier, so it can't be unverified
		if (emailUnverified && !userInfo[identifierKey]) {
			logger.warn(oneLine`
				[OAuth2] Unverified email can't be the identifier for provider
				${JSON.stringify(provider)}
			`);

			throw new InvalidCredentialsError();
		}

		const updatePayload: Record<string, unknown> = {
			auth_data: userPayload.auth_data,
		};

		// Make sure a user's role gets updated if their oauth2 group or role mapping
		// changes
		if (this.config['roleMapping']) {
			updatePayload['role'] = role;
		}

		// OPEN(#772): the email still syncs only with syncUserInfo, as before identities
		if (syncUserInfo) {
			updatePayload['first_name'] = userPayload.first_name;
			updatePayload['last_name'] = userPayload.last_name;
			updatePayload['email'] = userPayload.email;
		}

		return await resolveSsoIdentity({ knex: this.knex, schema: this.schema }, {
			logPrefix: '[OAuth2]',
			provider,
			identifier,
			email,
			emailVerified: emailVerifiedKey === undefined
				? false
				: isEmailVouched(userInfo[emailVerifiedKey]),
			emailUnverified,
			userInfo,
			scope: tokenSet.scope ?? this.config['scope'] ?? DEFAULT_SCOPE,
			updatePayload,
			createPayload: userPayload,
			hookMeta: {
				identifier,
				provider: this.config['provider'],
				providerPayload: { accessToken: tokenSet.access_token, idToken: tokenSet.id_token, userInfo },
			},
			allowPublicRegistration,
		}, options);
	}

	override async login(user: User): Promise<void> {
		return this.refresh(user);
	}

	override async refresh(user: User): Promise<void> { // bb-out-of-scope: #622 OAuth2 login
		const logger = useLogger();

		let authData = user.identity?.auth_data as AuthData;

		if (typeof authData === 'string') {
			try {
				authData = parseJSON(authData);
			} catch {
				logger.warn(`[OAuth2] Session data isn't valid JSON: ${authData}`);
			}
		}

		if (authData?.['refreshToken']) {
			try {
				const tokenSet = await this.client.refresh(authData['refreshToken']);

				// Update user refreshToken if provided
				if (tokenSet.refresh_token && user.identity) {
					await updateIdentityAuthData(
						{ knex: this.knex, schema: this.schema },
						user.identity.id,
						JSON.stringify({ refreshToken: tokenSet.refresh_token }),
					);
				}
			} catch (e) {
				throw handleError(e);
			}
		}
	}
}

/**
 * Point 22 A: a link asks the provider for a fresh login, so the identity it
 * adds is the one the user logs in with now, not the one already open there.
 */
function toPromptParam(
	prompt: boolean,
	identityPurpose: IdentityPurpose,
): string | undefined {
	if (identityPurpose === 'link') {
		return 'login';
	}

	return prompt
		? 'consent'
		: undefined;
}

const handleError = (e: any) => {
	const logger = useLogger();

	if (e instanceof errors.OPError) {
		if (e.error === 'invalid_grant') {
			// Invalid token
			logger.warn(e, `[OAuth2] Invalid grant`);
			return new InvalidTokenError();
		}

		// Server response error
		logger.warn(e, `[OAuth2] Unknown OP error`);
		return new ServiceUnavailableError({
			service: 'oauth2',
			reason: `Service returned unexpected response: ${e.error_description}`,
		});
	} else if (e instanceof errors.RPError) {
		// Internal client error
		logger.warn(e, `[OAuth2] Unknown RP error`);
		return new InvalidCredentialsError();
	}

	logger.warn(e, `[OAuth2] Unknown error`);
	return e;
};

export function createOAuth2AuthRouter(
	providerName: string,
	identityPurpose: IdentityPurpose = 'login',
): Router { // bb-out-of-scope: #622 OAuth2 login
	const router = Router();
	const env = useEnv();
	const cookieName = toFlowCookieName('oauth2', providerName, identityPurpose);

	/**
	 * Signs the flow's cookie and sends the browser to the provider. Point 26 C:
	 * a link's account is the one its cookie names, the INVALID_TOKEN retry
	 * signs it again rather than reading a session.
	 */
	const startFlow = async (
		res: Response,
		flowState: { redirect: unknown; prompt: boolean; linkUser: string | null },
	) => {
		const provider = getAuthProvider(providerName) as OAuth2AuthDriver;
		const codeVerifier = provider.generateCodeVerifier();

		const token = jwt.sign({ verifier: codeVerifier, ...flowState }, getSecret(), {
			expiresIn: '5m',
			issuer: 'directus',
		});

		res.cookie(cookieName, token, {
			httpOnly: true,
			sameSite: 'lax',
		});

		return res.redirect(provider.generateAuthUrl(
			codeVerifier,
			flowState.prompt,
			identityPurpose,
		));
	};

	router.get(
		'/',
		asyncHandler(async (req, res) => {
			const redirect = req.query['redirect'];

			const linkUser = identityPurpose === 'link'
				? getLinkUser(req)
				: null;

			if (isLoginRedirectAllowed(redirect, providerName) === false) {
				throw new InvalidPayloadError({ reason: `URL "${redirect}" can't be used to redirect after login` });
			}

			return await startFlow(res, {
				redirect,
				prompt: !!req.query['prompt'],
				linkUser,
			});
		}),
		respond,
	);

	router.post(
		'/callback',
		express.urlencoded({ extended: false }),
		(req, res) => {
			res.redirect(303, `./callback?${new URLSearchParams(req.body)}`);
		},
		respond,
	);

	router.get(
		'/callback',
		asyncHandler(async (req, res, next) => {
			const logger = useLogger();

			let tokenData;

			try {
				tokenData = verifyJWT(req.cookies[cookieName], getSecret()) as {
					verifier: string;
					redirect?: string;
					prompt: boolean;
					linkUser?: string | null;
				};
			} catch (e: any) {
				logger.warn(e, `[OAuth2] Couldn't verify OAuth2 cookie`);
				throw new InvalidCredentialsError();
			}

			const { verifier, redirect, prompt, linkUser } = tokenData;

			const accountability: Accountability = createDefaultAccountability({
				ip: getIPFromReq(req),
			});

			const userAgent = req.get('user-agent')?.substring(0, 1024);
			if (userAgent) accountability.userAgent = userAgent;

			const origin = req.get('origin');
			if (origin) accountability.origin = origin;

			const authenticationService = new AuthenticationService({
				accountability,
				schema: req.schema,
			});

			const authModeEnvVarName = `AUTH_${providerName.toUpperCase()}_MODE` as const;
			const authMode = env[authModeEnvVarName] ?? 'session';

			const callbackPayload = {
				code: req.query['code'],
				codeVerifier: verifier,
				state: req.query['state'],
			};

			let authResponse;

			try {
				res.clearCookie(cookieName);

				// A link adds the identity to the session it started in, and opens none
				if (identityPurpose === 'link') {
					const linkedIdentity = await getAuthProvider(providerName)
						.getIdentity(callbackPayload, {
							purpose: 'link',
							linkUser: linkUser ?? null,
						});

					if (redirect) {
						return res.redirect(redirect);
					}

					res.locals['payload'] = { data: { id: linkedIdentity.id } };

					return next();
				}

				authResponse = await authenticationService.login(
					providerName,
					callbackPayload,
					{ session: authMode === 'session', purpose: identityPurpose },
				);
			} catch (error: any) {
				// Prompt user for a new refresh_token if invalidated
				if (isDirectusError(error, ErrorCode.InvalidToken) && !prompt) {
					const redirectQuery = redirect
						? `redirect=${redirect}&`
						: '';

					return res.redirect(`./?${redirectQuery}prompt=true`);
				}

				if (redirect) {
					let reason = 'UNKNOWN_EXCEPTION';

					if (isDirectusError(error)) {
						reason = error.code;
					} else {
						logger.warn(error, `[OAuth2] Unexpected error during OAuth2 login`);
					}

					return res.redirect(`${redirect.split('?')[0]}?reason=${reason}`);
				}

				logger.warn(error, `[OAuth2] Unexpected error during OAuth2 login`);
				throw error;
			}

			const { accessToken, refreshToken, expires } = authResponse;

			if (redirect) {
				if (authMode === 'session') {
					res.cookie(
						env['SESSION_COOKIE_NAME'],
						accessToken,
						SESSION_COOKIE_OPTIONS,
					);
				} else {
					res.cookie(
						env['REFRESH_TOKEN_COOKIE_NAME'],
						refreshToken,
						REFRESH_COOKIE_OPTIONS,
					);
				}

				return res.redirect(redirect);
			}

			res.locals['payload'] = {
				data: { access_token: accessToken, refresh_token: refreshToken, expires },
			};

			next();
		}),
		respond,
	);

	return router;
}
