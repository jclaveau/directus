import { useEnv } from '@directus/env';
import { InvalidCredentialsError, InvalidPayloadError } from '@directus/errors';
import type { Accountability } from '@directus/types';
import argon2 from 'argon2';
import { Router } from 'express';
import Joi from 'joi';
import { performance } from 'node:perf_hooks';
import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from '../../constants.js';
import { respond } from '../../middleware/respond.js';
import { createDefaultAccountability } from '../../permissions/utils/create-default-accountability.js';
import { AuthenticationService } from '../../services/authentication.js';
import type {
	AuthProtocolOptions,
	AuthenticationMode,
	IdentityLookupOptions,
	User,
	UserIdentity,
} from '../../types/index.js';
import asyncHandler from '../../utils/async-handler.js';
import { getIPFromReq } from '../../utils/get-ip-from-req.js';
import { stall } from '../../utils/stall.js';
import { AuthProtocol } from '../auth.js';
import { UserIdentitiesService } from '../../services/user-identities.js';
import { EMAIL_IDENTITY_KIND } from '../utils/user-identities.js';

export class PasswordAuthProtocol extends AuthProtocol {
	constructor(options: AuthProtocolOptions, config: Record<string, any>) {
		super(options, config);

		// Every password provider logs in with an `email` identity, whatever its
		// name; an SSO protocol extending this one keeps its provider's kind
		if (new.target === PasswordAuthProtocol) {
			this.identityKind = EMAIL_IDENTITY_KIND;
		}
	}

	override async getIdentity(
		payload: Record<string, any>,
		_options: IdentityLookupOptions,
	): Promise<UserIdentity> {
		if (!payload['email']) {
			throw new InvalidCredentialsError();
		}

		const identity = await new UserIdentitiesService({
			knex: this.knex,
			schema: this.schema,
		}).readPasswordLoginIdentity(payload['email']);

		if (!identity) {
			throw new InvalidCredentialsError();
		}

		return identity;
	}

	async verify(user: User, password?: string): Promise<void> {
		if (!user.password || !(await argon2.verify(user.password, password as string))) {
			throw new InvalidCredentialsError();
		}
	}

	override async login(user: User, payload: Record<string, any>): Promise<void> {
		await this.verify(user, payload['password']);
	}
}

export function createPasswordAuthRouter(provider: string): Router {
	const env = useEnv();

	const router = Router();

	const userLoginSchema = Joi.object({
		email: Joi.string().email().required(),
		password: Joi.string().required(),
		mode: Joi.string().valid('cookie', 'json', 'session'),
		otp: Joi.string(),
	}).unknown();

	router.post(
		'/',
		asyncHandler(async (req, res, next) => {
			const STALL_TIME = env['LOGIN_STALL_TIME'];
			const timeStart = performance.now();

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

			const { error } = userLoginSchema.validate(req.body);

			if (error) {
				await stall(STALL_TIME, timeStart);
				throw new InvalidPayloadError({ reason: error.message });
			}

			const mode: AuthenticationMode = req.body.mode ?? 'json';

			const { accessToken, refreshToken, expires } = await authenticationService.login(provider, req.body, {
				session: mode === 'session',
				otp: req.body?.otp,
			});

			const payload = { expires } as { expires: number; access_token?: string; refresh_token?: string };

			if (mode === 'json') {
				payload.refresh_token = refreshToken;
				payload.access_token = accessToken;
			}

			if (mode === 'cookie') {
				res.cookie(
					env['REFRESH_TOKEN_COOKIE_NAME'],
					refreshToken,
					REFRESH_COOKIE_OPTIONS,
				);

				payload.access_token = accessToken;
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
