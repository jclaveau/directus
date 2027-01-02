import {
	InvalidCredentialsError,
	InvalidPayloadError,
	isDirectusError,
} from '@directus/errors';
import type {
	AuthProtocolContext,
	FlowPurpose,
} from '@directus/extensions-sdk/scalabus';
import type { Accountability, SchemaOverview } from '@directus/types';
import express, { Router, type Request } from 'express';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import type { SamlProvider } from './saml-auth-protocol.js';

/** TODO(#777): a SAML identity proves its user again too */
export type SamlFlowPurpose = Exclude<FlowPurpose, 'reauthenticate'>;

/**
 * What a start keeps for the ACS (point 29.2 A). The IdP posts its answer
 * cross-site, so the cookie is `sameSite: 'none'`, and the RelayState that
 * comes back with the answer is the nonce alone.
 */
type SamlFlowState = {
	purpose: SamlFlowPurpose;
	accountUserId: string | null;
	redirect: string | null;
	requestId: string;
	nonce: string;
};

/** What core's middleware sets on the request before the routes run */
type ServiceRequest = Request & {
	accountability?: Accountability | null;
	schema: SchemaOverview;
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
	context: AuthProtocolContext,
	req: Request,
	providerName: string,
	relayState: unknown,
): SamlFlowState | null {
	const { auth: authKit, logger } = context;

	if (typeof relayState !== 'string') {
		return null;
	}

	for (const flowPurpose of authKit.FLOW_PURPOSES) {
		const flowCookie = req.cookies?.[
			authKit.toFlowCookieName('saml', providerName, flowPurpose)
		];

		if (flowCookie === undefined) {
			continue;
		}

		let flowCookiePayload: SamlFlowState;

		try {
			flowCookiePayload = authKit.verifyJWT(
				flowCookie,
				authKit.getSecret(),
			) as SamlFlowState;
		}
		catch (error) {
			logger.warn(
				error,
				`[saml:${providerName}] Couldn't verify the SAML flow cookie`,
			);

			continue;
		}

		if (
			flowCookiePayload.nonce === relayState
			&& flowCookiePayload.purpose === flowPurpose
		) {
			return flowCookiePayload;
		}
	}

	return null;
}

/**
 * Where an answer with no flow goes back to: its RelayState when that is a
 * path or a URL the redirect allow list accepts, as the start route checks.
 */
function toUnsolicitedRedirect(
	context: AuthProtocolContext,
	relayState: unknown,
	providerName: string,
): string | null {
	if (typeof relayState !== 'string') {
		return null;
	}

	const isPathOrUrl = URL.canParse(relayState)
		|| (relayState.startsWith('/') && !relayState.startsWith('//'));

	return isPathOrUrl
		&& context.auth.isLoginRedirectAllowed(relayState, providerName)
		? relayState
		: null;
}

export function createSamlAuthRouter(
	context: AuthProtocolContext,
	providerName: string,
	flowPurpose: SamlFlowPurpose,
): Router { // bb-out-of-scope: #777 SAML login
	const { auth: authKit, env, logger, services } = context;
	const router = Router();

	const readSamlProvider = (): SamlProvider => {
		return authKit.getAuthProvider(providerName) as SamlProvider;
	};

	router.get(
		'/',
		authKit.checkAuthRateLimit,
		authKit.asyncHandler(async (req, res) => {
			const redirectTarget = req.query['redirect'];

			if (authKit.isLoginRedirectAllowed(redirectTarget, providerName) === false) {
				throw new InvalidPayloadError({
					reason: `URL "${redirectTarget}" can't be used to redirect after login`,
				});
			}

			const accountUserId = flowPurpose === 'link'
				? await authKit.readProvenLinkUser(req)
				: null;

			const { sp, idp } = readSamlProvider();

			const {
				id: requestId,
				context: url,
			} = sp.createLoginRequest(idp, 'redirect');

			const relayNonce = randomBytes(32).toString('base64url');

			const flowCookiePayload: SamlFlowState = {
				purpose: flowPurpose,
				accountUserId,
				redirect: (redirectTarget as string | undefined) ?? null,
				requestId,
				nonce: relayNonce,
			};

			res.cookie(
				authKit.toFlowCookieName('saml', providerName, flowPurpose),
				jwt.sign(flowCookiePayload, authKit.getSecret(), {
					expiresIn: '5m',
					issuer: 'directus',
				}),
				{ ...FLOW_COOKIE_OPTIONS, maxAge: 5 * 60 * 1000 },
			);

			const parsedUrl = new URL(url);
			parsedUrl.searchParams.append('RelayState', relayNonce);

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
		authKit.asyncHandler(async (_req, res) => {
			const { sp } = readSamlProvider();
			return res.header('Content-Type', 'text/xml').send(sp.getMetadata());
		}),
	);

	router.post(
		'/logout',
		authKit.asyncHandler(async (req, res) => {
			const { sp, idp } = readSamlProvider();

			const { context: logoutUrl } = sp.createLogoutRequest(
				idp,
				'redirect',
				req.body,
			);

			const authService = new services.AuthenticationService({
				accountability: (req as ServiceRequest).accountability,
				schema: (req as ServiceRequest).schema,
			});

			const sessionCookieName = env['SESSION_COOKIE_NAME'];

			if (req.cookies[sessionCookieName]) {
				await authService.logout(req.cookies[sessionCookieName]);

				res.clearCookie(
					sessionCookieName,
					authKit.SESSION_COOKIE_OPTIONS,
				);
			}

			return res.redirect(logoutUrl);
		}),
	);

	router.post(
		'/acs',
		authKit.checkCallbackRateLimit,
		express.urlencoded({ extended: false }),
		authKit.asyncHandler(async (req, res, next) => {
			const relayState: unknown = req.body?.RelayState;

			const flowCookiePayload = readFlowState(
				context,
				req,
				providerName,
				relayState,
			);

			const redirectTarget = flowCookiePayload === null
				? toUnsolicitedRedirect(context, relayState, providerName)
				: flowCookiePayload.redirect;

			// Point 64 A: a register creates the account here, so it spends the
			// budget of `/users/register/email`. Ruling 68 A: past it, the kit
			// redirects to the login page and the answer ends there.
			if (
				flowCookiePayload?.purpose === 'register'
				&& await authKit.spendRegistrationBudgetOrRedirect(req, res)
			) {
				return;
			}

			const authModeEnvVarName = `AUTH_${providerName.toUpperCase()}_MODE`;
			const authMode = env[authModeEnvVarName] ?? 'session';

			try {
				if (flowCookiePayload !== null) {
					res.clearCookie(
						authKit.toFlowCookieName(
							'saml',
							providerName,
							flowCookiePayload.purpose,
						),
						FLOW_COOKIE_OPTIONS,
					);
				}

				const { sp, idp } = readSamlProvider();
				const { extract } = await sp.parseLoginResponse(idp, 'post', req);

				// An answer made for another request than the flow's own is refused
				if (
					flowCookiePayload !== null
					&& extract.response?.inResponseTo !== flowCookiePayload.requestId
				) {
					logger.warn(
						`[saml:${providerName}] The response answers another request than`
							+ ' its flow\'s',
					);

					throw new InvalidCredentialsError();
				}

				const answerPurpose = flowCookiePayload?.purpose ?? 'login';

				// A link adds the identity to the account that started it, and
				// opens no session
				if (answerPurpose === 'link') {
					const linkedIdentity = await readSamlProvider().getIdentity(
						extract.attributes,
						{
							purpose: 'link',
							accountUserId: flowCookiePayload?.accountUserId ?? null,
							ip: (req as ServiceRequest).accountability?.ip ?? null,
						},
					);

					if (redirectTarget) {
						return res.redirect(redirectTarget);
					}

					res.locals['payload'] = { data: { id: linkedIdentity.id } };

					return next();
				}

				const authService = new services.AuthenticationService({
					accountability: (req as ServiceRequest).accountability,
					schema: (req as ServiceRequest).schema,
				});

				const loginOptions = {
					session: authMode === 'session',
					purpose: answerPurpose,
				};

				const {
					accessToken,
					refreshToken,
					expires,
				} = await authService.login(
					providerName,
					extract.attributes,
					loginOptions,
				);

				res.locals['payload'] = {
					data: {
						access_token: accessToken,
						refresh_token: refreshToken,
						expires,
					},
				};

				if (redirectTarget) {
					if (authMode === 'session') {
						res.cookie(
							env['SESSION_COOKIE_NAME'],
							accessToken,
							authKit.SESSION_COOKIE_OPTIONS,
						);
					}
					else {
						res.cookie(
							env['REFRESH_TOKEN_COOKIE_NAME'],
							refreshToken,
							authKit.REFRESH_COOKIE_OPTIONS,
						);
					}

					return res.redirect(redirectTarget);
				}

				return next();
			}
			catch (error) {
				if (redirectTarget) {
					let errorReason = 'UNKNOWN_EXCEPTION';

					if (isDirectusError(error)) {
						errorReason = error.code;
					}
					else {
						logger.warn(
							error,
							`[saml:${providerName}] Unexpected error during SAML login`,
						);
					}

					return res.redirect(
						`${redirectTarget.split('?')[0]}?reason=${errorReason}`,
					);
				}

				logger.warn(
					error,
					`[saml:${providerName}] Unexpected error during SAML login`,
				);

				throw error;
			}
		}),
		authKit.respond,
	);

	return router;
}
