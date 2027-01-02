import { InvalidPayloadError } from '@directus/errors';
import type {
	AuthProtocolContext,
	FlowPurpose,
	UserIdentity,
} from '@directus/extensions-sdk/scalabus';
import type { Accountability, SchemaOverview } from '@directus/types';
import { Router, type Request } from 'express';
import Joi from 'joi';

type AuthenticationMode = 'json' | 'cookie' | 'session';

const loginSchema = Joi.object({
	identifier: Joi.string().required(),
	password: Joi.string().required(),
	mode: Joi.string().valid('cookie', 'json', 'session'),
	otp: Joi.string(),
}).unknown();

export function createLdapRouter(
	protocolContext: AuthProtocolContext,
	providerName: string,
	flowPurpose: Exclude<FlowPurpose, 'reauthenticate'>,
): Router { // bb-out-of-scope: #619 LDAP login
	const {
		auth: authKit,
		env: coreEnv,
		services: coreServices,
	} = protocolContext;

	const ldapRouter = Router();

	ldapRouter.post(
		'/',
		authKit.checkAuthRateLimit,
		authKit.asyncHandler(async (httpRequest, httpResponse, nextHandler) => {
			const requestAccountability: Accountability = authKit
				.createDefaultAccountability({ ip: authKit.getIPFromReq(httpRequest) });

			const userAgent = httpRequest.get('user-agent')
				?.substring(0, 1024);

			if (userAgent) {
				requestAccountability.userAgent = userAgent;
			}

			const requestOrigin = httpRequest.get('origin');

			if (requestOrigin) {
				requestAccountability.origin = requestOrigin;
			}

			const authenticationService = new coreServices.AuthenticationService({
				accountability: requestAccountability,
				schema: (httpRequest as Request & { schema: SchemaOverview }).schema,
			});

			const { error: validationError } = loginSchema.validate(httpRequest.body);

			if (validationError) {
				throw new InvalidPayloadError({ reason: validationError.message });
			}

			// A link adds the identity to the session's account, and opens no
			// session
			if (flowPurpose === 'link') {
				const timeStart = performance.now();
				let linkedIdentity: UserIdentity;

				// Point 1 A: a refused link stalls like a refused login
				try {
					linkedIdentity = await authKit.getAuthProvider(providerName)
						.getIdentity(httpRequest.body, {
							purpose: 'link',
							accountUserId: await authKit.readProvenLinkUser(httpRequest),
							ip: requestAccountability.ip,
						});
				}
				catch (linkError) {
					await authKit.stall(coreEnv['LOGIN_STALL_TIME'], timeStart);
					throw linkError;
				}

				httpResponse.locals['payload'] = { data: { id: linkedIdentity.id } };

				return nextHandler();
			}

			const loginMode: AuthenticationMode = httpRequest.body.mode ?? 'json';

			const {
				accessToken,
				refreshToken,
				expires: tokenExpiry,
			} = await authenticationService.login(providerName, httpRequest.body, {
				session: loginMode === 'session',
				otp: httpRequest.body?.otp,
				purpose: flowPurpose,
			});

			const loginPayload = {
				access_token: accessToken,
				expires: tokenExpiry,
			} as {
				access_token: string;
				expires: number;
				refresh_token?: string;
			};

			if (loginMode === 'json') {
				loginPayload.refresh_token = refreshToken;
			}

			if (loginMode === 'cookie') {
				httpResponse.cookie(
					coreEnv['REFRESH_TOKEN_COOKIE_NAME'],
					refreshToken,
					authKit.REFRESH_COOKIE_OPTIONS,
				);
			}

			if (loginMode === 'session') {
				httpResponse.cookie(
					coreEnv['SESSION_COOKIE_NAME'],
					accessToken,
					authKit.SESSION_COOKIE_OPTIONS,
				);
			}

			httpResponse.locals['payload'] = { data: loginPayload };

			return nextHandler();
		}),
		authKit.respond,
	);

	return ldapRouter;
}
