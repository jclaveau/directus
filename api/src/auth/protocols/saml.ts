import * as validator from '@authenio/samlify-node-xmllint';
import { useEnv } from '@directus/env';
import {
	InvalidCredentialsError,
	InvalidPayloadError,
	isDirectusError,
} from '@directus/errors';
import express, { Router, type Request } from 'express';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import * as samlify from 'samlify';
import { getAuthProvider } from '../../auth.js';
import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from '../../constants.js';
import { useLogger } from '../../logger/index.js';
import { respond } from '../../middleware/respond.js';
import { AuthenticationService } from '../../services/authentication.js';
import { UsersService } from '../../services/users.js';
import type {
	AuthProtocolOptions,
	IdentityLookupOptions,
	FlowPurpose,
	User,
	UserIdentity,
} from '../../types/index.js';
import asyncHandler from '../../utils/async-handler.js';
import { getConfigFromEnv } from '../../utils/get-config-from-env.js';
import { getSecret } from '../../utils/get-secret.js';
import { verifyJWT } from '../../utils/jwt.js';
import { PasswordAuthProtocol } from './password.js';
import { isLoginRedirectAllowed } from '../../utils/is-login-redirect-allowed.js';
import { readLinkSessionUser } from '../utils/link-user.js';
import { IDENTITY_PURPOSES, toFlowCookieName } from '../utils/sso-purpose.js';
import { resolveSsoIdentity } from '../utils/sso-identity.js';
import { isEmailUnverified } from '../utils/verified-email.js';

// Register the samlify schema validator
samlify.setSchemaValidator(validator);

export class SAMLAuthProtocol extends PasswordAuthProtocol {
	sp: samlify.ServiceProviderInstance;
	idp: samlify.IdentityProviderInstance;
	usersService: UsersService;
	config: Record<string, any>;

	constructor(options: AuthProtocolOptions, config: Record<string, any>) {
		super(options, config);

		this.config = config;
		this.usersService = new UsersService({ knex: this.knex, schema: this.schema });

		const envPrefix = `AUTH_${config['provider'].toUpperCase()}`;

		this.sp = samlify.ServiceProvider(getConfigFromEnv(`${envPrefix}_SP`));
		this.idp = samlify.IdentityProvider(getConfigFromEnv(`${envPrefix}_IDP`));
	}

	override async getIdentity(
		payload: Record<string, any>,
		options: IdentityLookupOptions,
	): Promise<UserIdentity> { // bb-out-of-scope: #777 SAML login
		const logger = useLogger();

		const {
			provider,
			emailKey,
			identifierKey,
			givenNameKey,
			familyNameKey,
			allowPublicRegistration,
		} = this.config;

		const email = payload[emailKey ?? 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'];
		const identifier = payload[identifierKey || 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier'];

		if (!identifier) {
			logger.warn(
				`[SAML] Failed to find user identifier for provider "${provider}"`,
			);

			throw new InvalidCredentialsError();
		}

		const firstName = payload[givenNameKey ?? 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname'];
		const lastName = payload[familyNameKey ?? 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/surname'];

		return await resolveSsoIdentity({ knex: this.knex, schema: this.schema }, {
			logPrefix: '[SAML]',
			provider,
			identifier: identifier.toLowerCase(),
			email: email
? String(email)
: undefined,
			emailVerified: false,
			emailUnverified: isEmailUnverified(this.config, undefined),
			userInfo: { ...payload },
			scope: null,
			updatePayload: {},
			createPayload: {
				provider,
				first_name: firstName,
				last_name: lastName,
				email: email,
				external_identifier: identifier.toLowerCase(),
				role: this.config['defaultRoleId'],
			},
			hookMeta: {
				identifier: identifier.toLowerCase(),
				provider: this.config['provider'],
				providerPayload: { ...payload },
			},
			allowPublicRegistration,
		}, options);
	}

	// There's no local checks to be done when the user is authenticated in the IdP
	override async login(_user: User): Promise<void> {
		return;
	}
}

/**
 * What a start keeps for the ACS (point 29.2 A). The IdP posts its answer
 * cross-site, so the cookie is `sameSite: 'none'`, and the RelayState that
 * comes back with the answer is the nonce alone.
 */
type SamlFlowState = {
	purpose: FlowPurpose;
	linkUser: string | null;
	redirect: string | null;
	requestId: string;
	nonce: string;
};

const FLOW_COOKIE_OPTIONS = {
	httpOnly: true,
	sameSite: 'none',
	secure: true,
} as const;

/**
 * The flow whose cookie holds the RelayState's nonce, or null for an answer
 * no start of this browser asked for (IdP-initiated, or another browser's
 * RelayState): that one can only log in.
 */
function readFlowState(
	req: Request,
	providerName: string,
	relayState: unknown,
): SamlFlowState | null {
	if (typeof relayState !== 'string') {
		return null;
	}

	for (const flowPurpose of IDENTITY_PURPOSES) {
		const flowCookie = req.cookies?.[
			toFlowCookieName('saml', providerName, flowPurpose)
		];

		if (flowCookie === undefined) {
			continue;
		}

		let flowState: SamlFlowState;

		try {
			flowState = verifyJWT(flowCookie, getSecret()) as SamlFlowState;
		}
		catch (error) {
			useLogger().warn(error, `[SAML] Couldn't verify the SAML flow cookie`);
			continue;
		}

		if (flowState.nonce === relayState && flowState.purpose === flowPurpose) {
			return flowState;
		}
	}

	return null;
}

/**
 * Where an answer with no flow goes back to: its RelayState when that is a
 * path or a URL the redirect allow list accepts, as the start route checks.
 */
function toUnsolicitedRedirect(
	relayState: unknown,
	providerName: string,
): string | null {
	if (typeof relayState !== 'string') {
		return null;
	}

	const isPathOrUrl = URL.canParse(relayState)
		|| (relayState.startsWith('/') && !relayState.startsWith('//'));

	return isPathOrUrl && isLoginRedirectAllowed(relayState, providerName)
		? relayState
		: null;
}

export function createSAMLAuthRouter(
	providerName: string,
	flowPurpose: FlowPurpose = 'login',
) { // bb-out-of-scope: #777 SAML login
	const router = Router();
	const env = useEnv();

	router.get(
		'/',
		asyncHandler(async (req, res) => {
			const redirect = req.query['redirect'];

			if (isLoginRedirectAllowed(redirect, providerName) === false) {
				throw new InvalidPayloadError({
					reason: `URL "${redirect}" can't be used to redirect after login`,
				});
			}

			const linkUser = flowPurpose === 'link'
				? readLinkSessionUser(req)
				: null;

			const { sp, idp } = getAuthProvider(providerName) as SAMLAuthProtocol;
			const { id: requestId, context: url } = sp.createLoginRequest(idp, 'redirect');
			const nonce = randomBytes(32).toString('base64url');

			const flowState: SamlFlowState = {
				purpose: flowPurpose,
				linkUser,
				redirect: (redirect as string | undefined) ?? null,
				requestId,
				nonce,
			};

			res.cookie(
				toFlowCookieName('saml', providerName, flowPurpose),
				jwt.sign(flowState, getSecret(), { expiresIn: '5m', issuer: 'directus' }),
				{ ...FLOW_COOKIE_OPTIONS, maxAge: 5 * 60 * 1000 },
			);

			const parsedUrl = new URL(url);
			parsedUrl.searchParams.append('RelayState', nonce);

			return res.redirect(parsedUrl.toString());
		}),
	);

	// A link or a register only starts at its own route: the IdP answers all of
	// them at the login's ACS
	if (flowPurpose !== 'login') {
		return router;
	}

	router.get(
		'/metadata',
		asyncHandler(async (_req, res) => {
			const { sp } = getAuthProvider(providerName) as SAMLAuthProtocol;
			return res.header('Content-Type', 'text/xml').send(sp.getMetadata());
		}),
	);

	router.post(
		'/logout',
		asyncHandler(async (req, res) => {
			const { sp, idp } = getAuthProvider(providerName) as SAMLAuthProtocol;
			const { context } = sp.createLogoutRequest(idp, 'redirect', req.body);

			const authService = new AuthenticationService({
				accountability: req.accountability,
				schema: req.schema,
			});

			const sessionCookieName = env['SESSION_COOKIE_NAME'];

			if (req.cookies[sessionCookieName]) {
				await authService.logout(req.cookies[sessionCookieName]);
				res.clearCookie(sessionCookieName, SESSION_COOKIE_OPTIONS);
			}

			return res.redirect(context);
		}),
	);

	router.post(
		'/acs',
		express.urlencoded({ extended: false }),
		asyncHandler(async (req, res, next) => {
			const logger = useLogger();

			const relayState: unknown = req.body?.RelayState;
			const flowState = readFlowState(req, providerName, relayState);

			const redirect = flowState === null
				? toUnsolicitedRedirect(relayState, providerName)
				: flowState.redirect;

			const authModeEnvVarName = `AUTH_${providerName.toUpperCase()}_MODE` as const;
			const authMode = env[authModeEnvVarName] ?? 'session';

			try {
				if (flowState !== null) {
					res.clearCookie(
						toFlowCookieName('saml', providerName, flowState.purpose),
						FLOW_COOKIE_OPTIONS,
					);
				}

				const { sp, idp } = getAuthProvider(providerName) as SAMLAuthProtocol;
				const { extract } = await sp.parseLoginResponse(idp, 'post', req);

				// An answer made for another request than the flow's own is refused
				if (
					flowState !== null
					&& extract.response?.inResponseTo !== flowState.requestId
				) {
					logger.warn(`[SAML] The response answers another request than its flow's`);
					throw new InvalidCredentialsError();
				}

				const flowPurpose = flowState?.purpose ?? 'login';

				// A link adds the identity to the account that started it, and opens no
				// session
				if (flowPurpose === 'link') {
					const linkedIdentity = await getAuthProvider(providerName)
						.getIdentity(extract.attributes, {
							purpose: 'link',
							linkUser: flowState?.linkUser ?? null,
						});

					if (redirect) {
						return res.redirect(redirect);
					}

					res.locals['payload'] = { data: { id: linkedIdentity.id } };

					return next();
				}

				const authService = new AuthenticationService({
					accountability: req.accountability,
					schema: req.schema,
				});

				const { accessToken, refreshToken, expires } = await authService.login(
					providerName,
					extract.attributes,
					{
						session: authMode === 'session',
						purpose: flowPurpose,
					},
				);

				res.locals['payload'] = {
					data: {
						access_token: accessToken,
						refresh_token: refreshToken,
						expires,
					},
				};

				if (redirect) {
					if (authMode === 'session') {
						res.cookie(
							env['SESSION_COOKIE_NAME'],
							accessToken,
							SESSION_COOKIE_OPTIONS,
						);
					}
					else {
						res.cookie(
							env['REFRESH_TOKEN_COOKIE_NAME'],
							refreshToken,
							REFRESH_COOKIE_OPTIONS,
						);
					}

					return res.redirect(redirect);
				}

				return next();
			}
			catch (error) {
				if (redirect) {
					let reason = 'UNKNOWN_EXCEPTION';

					if (isDirectusError(error)) {
						reason = error.code;
					}
					else {
						logger.warn(error, `[SAML] Unexpected error during SAML login`);
					}

					return res.redirect(`${redirect.split('?')[0]}?reason=${reason}`);
				}

				logger.warn(error, `[SAML] Unexpected error during SAML login`);
				throw error;
			}
		}),
		respond,
	);

	return router;
}
