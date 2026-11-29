import * as validator from '@authenio/samlify-node-xmllint';
import { useEnv } from '@directus/env';
import {
	InvalidCredentialsError,
	InvalidPayloadError,
	isDirectusError,
} from '@directus/errors';
import express, { Router } from 'express';
import * as samlify from 'samlify';
import { getAuthProvider } from '../../auth.js';
import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from '../../constants.js';
import { useLogger } from '../../logger/index.js';
import { respond } from '../../middleware/respond.js';
import { AuthenticationService } from '../../services/authentication.js';
import { UsersService } from '../../services/users.js';
import type {
	AuthDriverOptions,
	IdentityLookupOptions,
	User,
	UserIdentity,
} from '../../types/index.js';
import asyncHandler from '../../utils/async-handler.js';
import { getConfigFromEnv } from '../../utils/get-config-from-env.js';
import { LocalAuthDriver } from './local.js';
import { isLoginRedirectAllowed } from '../../utils/is-login-redirect-allowed.js';
import { resolveSsoIdentity } from '../utils/sso-identity.js';
import { isEmailUnverified } from '../utils/verified-email.js';

// Register the samlify schema validator
samlify.setSchemaValidator(validator);

export class SAMLAuthDriver extends LocalAuthDriver {
	sp: samlify.ServiceProviderInstance;
	idp: samlify.IdentityProviderInstance;
	usersService: UsersService;
	config: Record<string, any>;

	constructor(options: AuthDriverOptions, config: Record<string, any>) {
		super(options, config);

		this.config = config;
		this.usersService = new UsersService({ knex: this.knex, schema: this.schema });

		this.sp = samlify.ServiceProvider(getConfigFromEnv(`AUTH_${config['provider'].toUpperCase()}_SP`));
		this.idp = samlify.IdentityProvider(getConfigFromEnv(`AUTH_${config['provider'].toUpperCase()}_IDP`));
	}

	override async getUserID(payload: Record<string, any>): Promise<string> {
		const identity = await this.getIdentity(payload, {
			purpose: 'login',
			linkUser: null,
		});

		return identity.user;
	}

	// Point 3 A: the ACS callback carries no state of its own, so a SAML
	// provider never links. OPEN(#772): nor registers, for the same reason
	override async getIdentity(
		payload: Record<string, any>,
		options: IdentityLookupOptions,
	): Promise<UserIdentity> { // bb-out-of-scope: #622 SAML login
		const logger = useLogger();

		const { provider, emailKey, identifierKey, givenNameKey, familyNameKey, allowPublicRegistration } = this.config;

		const email = payload[emailKey ?? 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress'];
		const identifier = payload[identifierKey || 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier'];

		if (!identifier) {
			logger.warn(`[SAML] Failed to find user identifier for provider "${provider}"`);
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

export function createSAMLAuthRouter(providerName: string) { // bb-out-of-scope: #622 SAML login
	const router = Router();
	const env = useEnv();

	router.get(
		'/metadata',
		asyncHandler(async (_req, res) => {
			const { sp } = getAuthProvider(providerName) as SAMLAuthDriver;
			return res.header('Content-Type', 'text/xml').send(sp.getMetadata());
		}),
	);

	router.get(
		'/',
		asyncHandler(async (req, res) => {
			const { sp, idp } = getAuthProvider(providerName) as SAMLAuthDriver;
			const { context: url } = sp.createLoginRequest(idp, 'redirect');
			const parsedUrl = new URL(url);

			if (req.query['redirect']) {
				const redirect = req.query['redirect'] as string;

				if (isLoginRedirectAllowed(redirect, providerName) === false) {
					throw new InvalidPayloadError({ reason: `URL "${redirect}" can't be used to redirect after login` });
				}

				parsedUrl.searchParams.append('RelayState', redirect);
			}

			return res.redirect(parsedUrl.toString());
		}),
	);

	router.post(
		'/logout',
		asyncHandler(async (req, res) => {
			const { sp, idp } = getAuthProvider(providerName) as SAMLAuthDriver;
			const { context } = sp.createLogoutRequest(idp, 'redirect', req.body);

			const authService = new AuthenticationService({ accountability: req.accountability, schema: req.schema });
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

			const relayState: string | undefined = req.body?.RelayState;

			const authModeEnvVarName = `AUTH_${providerName.toUpperCase()}_MODE` as const;
			const authMode = env[authModeEnvVarName] ?? 'session';

			try {
				const { sp, idp } = getAuthProvider(providerName) as SAMLAuthDriver;
				const { extract } = await sp.parseLoginResponse(idp, 'post', req);

				const authService = new AuthenticationService({ accountability: req.accountability, schema: req.schema });

				const { accessToken, refreshToken, expires } = await authService.login(providerName, extract.attributes, {
					session: authMode === 'session',
				});

				res.locals['payload'] = {
					data: {
						access_token: accessToken,
						refresh_token: refreshToken,
						expires,
					},
				};

				if (relayState) {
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

					return res.redirect(relayState);
				}

				return next();
			} catch (error) {
				if (relayState) {
					let reason = 'UNKNOWN_EXCEPTION';

					if (isDirectusError(error)) {
						reason = error.code;
					} else {
						logger.warn(error, `[SAML] Unexpected error during SAML login`);
					}

					return res.redirect(`${relayState.split('?')[0]}?reason=${reason}`);
				}

				logger.warn(error, `[SAML] Unexpected error during SAML login`);
				throw error;
			}
		}),
		respond,
	);

	return router;
}
