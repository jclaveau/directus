import { useEnv } from '@directus/env';
import {
	ErrorCode,
	ForbiddenError,
	InvalidCredentialsError,
	InvalidPayloadError,
	isDirectusError,
	UserSuspendedError,
} from '@directus/errors';
import type {
	SsoAuthProtocolInstance,
	SsoPrompt,
} from '@directus/extensions/scalabus';
import type { Accountability } from '@directus/types';
import express, { Router, type Response } from 'express';
import jwt from 'jsonwebtoken';
import type { StringValue } from 'ms';
import { getAuthProvider } from '../auth.js';
import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from '../constants.js';
import getDatabase from '../database/index.js';
import { useLogger } from '../logger/index.js';
import { checkCallbackRateLimit } from '../middleware/rate-limiter-auth.js';
import { respond } from '../middleware/respond.js';
import {
	createDefaultAccountability,
} from '../permissions/utils/create-default-accountability.js';
import { AuthenticationService } from '../services/authentication.js';
import type { FlowPurpose } from '../types/index.js';
import asyncHandler from '../utils/async-handler.js';
import { getIPFromReq } from '../utils/get-ip-from-req.js';
import { getSecret } from '../utils/get-secret.js';
import { isLoginRedirectAllowed } from '../utils/is-login-redirect-allowed.js';
import { verifyJWT } from '../utils/jwt.js';
import { toUserPageUrl } from '../utils/user-page-url.js';
import { setAddressProofCookie } from './utils/address-proof-cookie.js';
import {
	LINK_SESSION_REFUSAL,
	readBrowserSession,
	readProvenLinkSession,
} from './utils/browser-session.js';
import {
	hasLiveLoginSession,
	isUserActive,
	readLoginId,
	recordLoginReauthentication,
} from './utils/reauthentication.js';
import { toFlowCookieName } from './utils/sso-purpose.js';

/**
 * 92 A: what a provider answers a prompt none login it would show a screen to,
 * the OpenID Connect `error` of its callback
 */
const PROMPT_NONE_REFUSALS = new Set<unknown>([
	'login_required',
	'interaction_required',
	'consent_required',
	'account_selection_required',
]);

/** 92 1 A: the purposes whose provider is always asked a fresh login */
const FRESH_LOGIN_PURPOSES = new Set<FlowPurpose>(['link', 'reauthenticate']);

/**
 * 92 A: a start's `?prompt=`, `true` the INVALID_TOKEN retry's consent, `none`
 * no screen, refused (1 A) where the purpose asks a fresh login; any other
 * value is refused by name
 */
function readStartPrompt(
	queryPrompt: unknown,
	flowPurpose: FlowPurpose,
): SsoPrompt {
	if (queryPrompt === undefined) {
		return false;
	}

	if (queryPrompt === 'true') {
		return true;
	}

	if (queryPrompt === 'none' && !FRESH_LOGIN_PURPOSES.has(flowPurpose)) {
		return 'none';
	}

	throw new InvalidPayloadError({
		reason: `Prompt ${JSON.stringify(queryPrompt)}`
			+ ` isn't one a ${flowPurpose} can ask`,
	});
}

/** 92 A: a start's `?login_hint=`, the address the provider logs in */
function readLoginHint(queryLoginHint: unknown): string | undefined {
	if (queryLoginHint === undefined || typeof queryLoginHint === 'string') {
		return queryLoginHint;
	}

	throw new InvalidPayloadError({
		reason: `Login hint ${JSON.stringify(queryLoginHint)} isn't one text`,
	});
}

/**
 * Point 53 A: the login, link, register and reauthenticate (160 A) router
 * of an oauth2 or openid provider, `protocolName` naming its cookie and its
 * logs; each protocol keeps its own token exchange.
 */
export function createSsoAuthRouter(
	providerName: string,
	protocolName: string,
	flowPurpose: FlowPurpose,
): Router {
	const router = Router();
	const env = useEnv();
	const cookieName = toFlowCookieName(protocolName, providerName, flowPurpose);

	/**
	 * Signs the flow's cookie and sends the browser to the provider. Point 26 C:
	 * a link's account is the one its cookie names, the INVALID_TOKEN retry
	 * signs it again rather than reading a session.
	 */
	const startFlow = async (
		res: Response,
		flowCookiePayload: {
			redirect: unknown;
			prompt: SsoPrompt;
			accountUserId: string | null;
			/**
			 * 156 A: the session a reauthenticate proves, the callback writes; 5 A,
			 * 6 A: by its login, which its refreshes keep, never its token
			 */
			loginId?: string;
			/** 92 3 A: kept for the restart of a prompt none refusal */
			loginHint?: string;
		},
	) => {
		const authProvider = getAuthProvider(providerName) as SsoAuthProtocolInstance;
		const codeVerifier = authProvider.generateCodeVerifier();

		const signedToken = jwt.sign({
			purpose: flowPurpose,
			provider: providerName,
			verifier: codeVerifier,
			...flowCookiePayload,
		}, getSecret(), {
			expiresIn: (
				env[`AUTH_${providerName.toUpperCase()}_LOGIN_TIMEOUT` as const] ?? '5m'
			) as StringValue | number,
			issuer: 'directus',
		});

		res.cookie(cookieName, signedToken, {
			httpOnly: true,
			sameSite: 'lax',
			// 5 A: sent over https only, as the session cookie is
			secure: Boolean(env['SESSION_COOKIE_SECURE']),
		});

		try {
			return res.redirect(await authProvider.generateAuthUrl(
				codeVerifier,
				flowCookiePayload.prompt,
				flowPurpose,
				flowCookiePayload.loginHint,
			));
		}
		catch {
			return res.redirect(
				toUserPageUrl('USER_LOGIN_URL')
					.setQuery('reason', ErrorCode.ServiceUnavailable)
					.toString(),
			);
		}
	};

	// Mounted under a cached path, a callback answers tokens the cache key knows
	// nothing of: neither `code` nor the flow's cookie is in it
	router.use((_req, res, next) => {
		res.locals['cache'] = false;
		next();
	});

	router.get(
		'/',
		// Ruling 70 A: the browser opens the start from the SSO button
		checkCallbackRateLimit,
		asyncHandler(async (req, res) => {
			const redirectTarget = req.query['redirect'];

			// 197 A: the redirect is checked first, so a stale proof never sends the
			// browser to a refused URL
			if (isLoginRedirectAllowed(redirectTarget, providerName) === false) {
				throw new InvalidPayloadError({
					reason: `URL ${JSON.stringify(redirectTarget)}`
						+ " can't be used to redirect after login",
				});
			}

			const startPrompt = readStartPrompt(req.query['prompt'], flowPurpose);
			const loginHint = readLoginHint(req.query['login_hint']);

			let accountUserId: string | null = null;
			let loginId: string | undefined;

			if (flowPurpose === 'link') {
				try {
					const linkSession = await readProvenLinkSession(req);

					accountUserId = linkSession.user;

					// 451 A: the callback asks the login the link started in
					loginId = await readLoginId(
						getDatabase(),
						linkSession.token,
						linkSession.user,
					);
				}
				catch (error) {
					// 197 A: the popup lands on the redirect, whose opener asks the proof
					// again, as a refused callback does (38 A)
					if (
						typeof redirectTarget === 'string'
						&& redirectTarget !== ''
						&& isDirectusError(error, ErrorCode.ReauthenticationRequired)
					) {
						return res.redirect(
							`${redirectTarget.split('?')[0]}?reason=${error.code}`,
						);
					}

					throw error;
				}
			}

			if (flowPurpose === 'reauthenticate') {
				const browserSession = await readBrowserSession(
					req,
					'Confirming it is you requires a logged-in session',
				);

				accountUserId = browserSession.user;

				loginId = await readLoginId(
					getDatabase(),
					browserSession.token,
					browserSession.user,
				);
			}

			return await startFlow(res, {
				redirect: redirectTarget,
				prompt: startPrompt,
				accountUserId,
				...(loginId !== undefined && { loginId }),
				...(loginHint !== undefined && { loginHint }),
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
		checkCallbackRateLimit,
		asyncHandler(async (req, res, next) => {
			const logger = useLogger();

			let tokenData;

			try {
				tokenData = verifyJWT(req.cookies[cookieName], getSecret()) as {
					purpose: FlowPurpose;
					provider: string;
					verifier: string;
					redirect?: string;
					prompt: SsoPrompt;
					accountUserId?: string | null;
					loginId?: string;
					loginHint?: string;
				};

				// A reauthenticate starts on a stale proof, its cookie renamed to the
				// link's would skip the link's own check
				if (
					tokenData.purpose !== flowPurpose
					|| tokenData.provider !== providerName
				) {
					throw new InvalidCredentialsError();
				}
			}
			catch (e: any) {
				logger.warn(
					e,
					`[${protocolName}:${providerName}] Couldn't verify the flow cookie`,
				);

				return res.redirect(
					toUserPageUrl('USER_LOGIN_URL')
						.setQuery('reason', ErrorCode.InvalidCredentials)
						.toString(),
				);
			}

			const {
				verifier,
				redirect,
				prompt,
				accountUserId,
				loginId,
				loginHint,
			} = tokenData;

			// 92 A: the provider asks a screen of a prompt none login, which starts
			// again asking none; the new cookie says no prompt, so it starts once,
			// on the account its login hint names (3 A)
			if (
				prompt === 'none'
				&& req.query['code'] === undefined
				&& PROMPT_NONE_REFUSALS.has(req.query['error'])
			) {
				res.clearCookie(cookieName);

				const restartParams: string[] = [];

				if (redirect) {
					restartParams.push(`redirect=${encodeURIComponent(redirect)}`);
				}

				if (loginHint !== undefined) {
					restartParams.push(`login_hint=${encodeURIComponent(loginHint)}`);
				}

				if (restartParams.length === 0) {
					return res.redirect('./');
				}

				return res.redirect(`./?${restartParams.join('&')}`);
			}

			const defaultAccountability: Accountability = createDefaultAccountability({
				ip: getIPFromReq(req),
			});

			const userAgent = req.get('user-agent')?.substring(0, 1024);

			if (userAgent) {
				defaultAccountability.userAgent = userAgent;
			}

			const requestOrigin = req.get('origin');

			if (requestOrigin) {
				defaultAccountability.origin = requestOrigin;
			}

			const authenticationService = new AuthenticationService({
				accountability: defaultAccountability,
				schema: req.schema,
			});

			const authModeEnvVarName = `AUTH_${providerName.toUpperCase()}_MODE` as const;
			const authMode = env[authModeEnvVarName] ?? 'session';

			const callbackPayload = {
				code: req.query['code'],
				codeVerifier: verifier,
				state: req.query['state'],
				iss: req.query['iss'],
			};

			let authResponse;

			try {
				res.clearCookie(cookieName);

				// A link adds the identity to the session it started in, and opens none
				if (flowPurpose === 'link') {
					// 451 A: a logout, or a reset ending the account's sessions, since
					// the start ends the link too
					if (
						!accountUserId
						|| !loginId
						|| !await hasLiveLoginSession(getDatabase(), loginId, accountUserId)
					) {
						// 38 A: a suspension ends the sessions too, and is told as one
						if (
							accountUserId
							&& !await isUserActive(getDatabase(), accountUserId)
						) {
							throw new UserSuspendedError();
						}

						throw new ForbiddenError({ reason: LINK_SESSION_REFUSAL });
					}

					const linkedIdentity = await getAuthProvider(providerName)
						.getIdentity(callbackPayload, {
							purpose: 'link',
							accountUserId: accountUserId ?? null,
							ip: defaultAccountability.ip,
						});

					if (redirect) {
						return res.redirect(redirect);
					}

					res.locals['payload'] = { data: { id: linkedIdentity.id } };

					return next();
				}

				// 156 A: a proof writes the session it started in, and opens none
				if (flowPurpose === 'reauthenticate') {
					if (!accountUserId || !loginId) {
						throw new InvalidCredentialsError();
					}

					await getAuthProvider(providerName).getIdentity(callbackPayload, {
						purpose: 'reauthenticate',
						accountUserId,
						ip: defaultAccountability.ip,
					});

					await recordLoginReauthentication(
						getDatabase(),
						loginId,
						accountUserId,
					);

					if (redirect) {
						return res.redirect(redirect);
					}

					return next();
				}

				authResponse = await authenticationService.login(
					providerName,
					callbackPayload,
					{ session: authMode === 'session', purpose: flowPurpose },
				);
			}
			catch (error: any) {
				// Prompt user for a new refresh_token if invalidated
				// 92 A: a prompt none login asks the consent it asked no screen of
				if (isDirectusError(error, ErrorCode.InvalidToken) && prompt !== true) {
					// Point 26 C: SameSite=strict withholds the session here, so a
					// link signs its cookie again from the one it verified
					if (flowPurpose === 'link' || flowPurpose === 'reauthenticate') {
						return await startFlow(res, {
							redirect,
							prompt: true,
							accountUserId: accountUserId ?? null,
							...(loginId !== undefined && { loginId }),
						});
					}

					const redirectQuery = redirect
						? `redirect=${encodeURIComponent(redirect)}&`
						: '';

					return res.redirect(`./?${redirectQuery}prompt=true`);
				}

				if (redirect) {
					let errorReason = 'UNKNOWN_EXCEPTION';
					let proofFragment = '';

					if (isDirectusError(error)) {
						errorReason = error.code;

						// 173.1 A: a fragment stays out of every server's logs
						if (isDirectusError<{ proof?: string }>(
							error,
							ErrorCode.AddressOnOtherAccount,
						) && error.extensions.proof !== undefined) {
							proofFragment = `#proof=${error.extensions.proof}`;
							setAddressProofCookie(res, error, authMode);
						}
					}
					else {
						logger.warn(
							error,
							`[${protocolName}:${providerName}] Unexpected error during the`
								+ ' login',
						);
					}

					return res.redirect(
						`${redirect.split('?')[0]}?reason=${errorReason}${proofFragment}`,
					);
				}

				logger.warn(
					error,
					`[${protocolName}:${providerName}] Unexpected error during the login`,
				);

				// 452 A: the error's JSON carries the proof the cookie names
				setAddressProofCookie(res, error, authMode);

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

			res.locals['payload'] = {
				data: { access_token: accessToken, refresh_token: refreshToken, expires },
			};

			next();
		}),
		respond,
	);

	return router;
}
