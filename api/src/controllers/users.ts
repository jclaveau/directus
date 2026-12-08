import {
	ErrorCode,
	ForbiddenError,
	InvalidCredentialsError,
	InvalidPayloadError,
	InvalidTokenError,
	isDirectusError,
} from '@directus/errors';
import type { PrimaryKey, RegisterUserInput } from '@directus/types';
import express from 'express';
import Joi from 'joi';
import checkRateLimit, {
	checkRegistrationCallbackLimit,
} from '../middleware/rate-limiter-registration.js';
import { respond } from '../middleware/respond.js';
import useCollection from '../middleware/use-collection.js';
import { validateBatch } from '../middleware/validate-batch.js';
import { scopedCachePurgeEnabled } from '../scoped-cache/index.js';
import { AuthenticationService } from '../services/authentication.js';
import { refuseStaleReauthentication } from '../auth/utils/reauthentication.js';
import getDatabase from '../database/index.js';
import { MetaService } from '../services/meta.js';
import { TFAService } from '../services/tfa.js';
import { UserIdentitiesService } from '../services/user-identities.js';
import { UsersService } from '../services/users.js';
import { findAuthProtocol } from '../auth/protocol-registry.js';
import { EMAIL_IDENTITY_KIND } from '../auth/utils/user-identities.js';
import asyncHandler from '../utils/async-handler.js';
import { getAuthProviders } from '../utils/get-auth-providers.js';
import { mutationBatchingFromQuery } from '../utils/mutation-batching-from-query.js';
import { sanitizeQuery } from '../utils/sanitize-query.js';

const router = express.Router();

router.use(useCollection('directus_users'));

router.post(
	'/',
	asyncHandler(async (req, res, next) => {
		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const mutationOptions = {
			mutationBatching: mutationBatchingFromQuery(req.query),
		};

		const savedKeys: PrimaryKey[] = [];

		if (Array.isArray(req.body)) {
			const keys = await service.createMany(req.body, mutationOptions);
			savedKeys.push(...keys);
		} else {
			const key = await service.createOne(req.body, mutationOptions);
			savedKeys.push(key);
		}

		try {
			if (Array.isArray(req.body)) {
				const items = await service.readMany(savedKeys, req.sanitizedQuery);
				res.locals['payload'] = { data: items };
			} else {
				const item = await service.readOne(savedKeys[0]!, req.sanitizedQuery);
				res.locals['payload'] = { data: item };
			}
		} catch (error: any) {
			if (isDirectusError(error, ErrorCode.Forbidden)) {
				return next();
			}

			throw error;
		}

		return next();
	}),
	respond,
);

const readHandler = asyncHandler(async (req, res, next) => {
	const service = new UsersService({
		accountability: req.accountability,
		schema: req.schema,
	});

	const metaService = new MetaService({
		accountability: req.accountability,
		schema: req.schema,
	});

	const item = await service.readByQuery(req.sanitizedQuery);
	const meta = await metaService.getMetaForQuery('directus_users', req.sanitizedQuery);

	res.locals['payload'] = { data: item || null, meta };
	return next();
});

router.get('/', validateBatch('read'), readHandler, respond);
router.search('/', validateBatch('read'), readHandler, respond);

router.get(
	'/me',
	asyncHandler(async (req, res, next) => {
		if (req.accountability?.share) {
			res.locals['payload'] = {
				data: {
					share: req.accountability?.share,
				},
			};

			return next();
		}

		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		try {
			const item = await service.readOne(req.accountability.user, req.sanitizedQuery);
			res.locals['payload'] = { data: item || null };
		} catch (error: any) {
			if (isDirectusError(error, ErrorCode.Forbidden)) {
				res.locals['payload'] = { data: { id: req.accountability.user } };
				return next();
			}

			throw error;
		}

		return next();
	}),
	respond,
);

router.get(
	'/:pk',
	asyncHandler(async (req, res, next) => {
		if (req.path.endsWith('me')) return next();

		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const items = await service.readOne(req.params['pk']!, req.sanitizedQuery);

		res.locals['payload'] = { data: items || null };
		return next();
	}),
	respond,
);

router.patch(
	'/me',
	asyncHandler(async (req, res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const primaryKey = await service.updateOne(
			req.accountability.user,
			req.body,
			{ mutationBatching: mutationBatchingFromQuery(req.query) },
		);

		const item = await service.readOne(primaryKey, req.sanitizedQuery);

		res.locals['payload'] = { data: item || null };
		return next();
	}),
	respond,
);

router.patch(
	'/me/track/page',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		if (!req.body.last_page) {
			throw new InvalidPayloadError({ reason: `"last_page" key is required` });
		}

		const service = new UsersService({ schema: req.schema });

		// Full mode would flush the whole cache on every navigation (upstream's
		// reason for the silence); scoped mode drops only the user's own slices.
		// The bare pin stays warm: any session can call this at the limiter's
		// rate, and the reads it names (listings, user hops) never decide on
		// `last_page`.
		await service.updateOne(
			req.accountability.user,
			{ last_page: req.body.last_page },
			{ autoPurgeCache: scopedCachePurgeEnabled(), purgeBareFingerprint: false },
		);

		return next();
	}),
	respond,
);

router.patch(
	'/',
	validateBatch('update'),
	asyncHandler(async (req, res, next) => {
		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const mutationOptions = {
			mutationBatching: mutationBatchingFromQuery(req.query),
		};

		let keys: PrimaryKey[] = [];

		if (Array.isArray(req.body)) {
			keys = await service.updateBatch(req.body, mutationOptions);
		} else if (req.body.keys) {
			keys = await service.updateMany(
				req.body.keys,
				req.body.data,
				mutationOptions,
			);
		} else {
			const sanitizedQuery = await sanitizeQuery(req.body.query, req.schema, req.accountability);

			keys = await service.updateByQuery(
				sanitizedQuery,
				req.body.data,
				mutationOptions,
			);
		}

		try {
			const result = await service.readMany(keys, req.sanitizedQuery);
			res.locals['payload'] = { data: result };
		} catch (error: any) {
			if (isDirectusError(error, ErrorCode.Forbidden)) {
				return next();
			}

			throw error;
		}

		return next();
	}),
	respond,
);

router.patch(
	'/:pk',
	asyncHandler(async (req, res, next) => {
		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const primaryKey = await service.updateOne(
			req.params['pk']!,
			req.body,
			{ mutationBatching: mutationBatchingFromQuery(req.query) },
		);

		try {
			const item = await service.readOne(primaryKey, req.sanitizedQuery);
			res.locals['payload'] = { data: item || null };
		} catch (error: any) {
			if (isDirectusError(error, ErrorCode.Forbidden)) {
				return next();
			}

			throw error;
		}

		return next();
	}),
	respond,
);

router.delete(
	'/',
	validateBatch('delete'),
	asyncHandler(async (req, _res, next) => {
		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		if (Array.isArray(req.body)) {
			await service.deleteMany(req.body);
		} else if (req.body.keys) {
			await service.deleteMany(req.body.keys);
		} else {
			const sanitizedQuery = await sanitizeQuery(req.body.query, req.schema, req.accountability);
			await service.deleteByQuery(sanitizedQuery);
		}

		return next();
	}),
	respond,
);

const addIdentitySchema = Joi.object({
	kind: Joi.string().valid(EMAIL_IDENTITY_KIND)
		.required(),
	value: Joi.string().email()
		.required(),
	password: Joi.any().forbidden()
		.messages({
			'any.unknown': 'An identity takes no password: PATCH /users/me sets it',
		}),
	verification_url: Joi.string().uri(),
});

/**
 * Point 6 C: an identity is added, never rewritten. An email identity
 * starts unverified, its address mailed a token only when
 * EMAIL_VERIFICATION_ON_IDENTITY_ADD is true (point 29.1 A), linking to
 * `verification_url` when given (point 132 A).
 */
router.post(
	'/me/identities',
	asyncHandler(async (req, res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const { error, value } = addIdentitySchema.validate(req.body);

		if (error) {
			throw new InvalidPayloadError({ reason: error.message });
		}

		const identitiesService = new UserIdentitiesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const identityId = await identitiesService.addEmailIdentity(
			req.accountability.user,
			value.value,
			value.verification_url ?? null,
		);

		// Point 23 A: the row, as the user may read it
		try {
			const identityRow = await identitiesService.readOne(identityId);
			res.locals['payload'] = { data: identityRow };
		}
		catch (error: any) {
			if (!isDirectusError(error, ErrorCode.Forbidden)) {
				throw error;
			}

			res.locals['payload'] = { data: { id: identityId } };
		}

		return next();
	}),
	respond,
);

const verificationTokenSchema = Joi.string();

const requestVerificationSchema = Joi.object({
	verification_url: Joi.string().uri(),
});

/**
 * Point 20 A: mails a token verifying an unverified email identity, under
 * the account's login attempts. Point 132 A: the mail links to the
 * `verification_url` of the body when given, a front-end page sending the
 * token to `GET /users/identities/verify-email`.
 */
router.post(
	'/me/identities/:identity/verify',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const { error, value } = requestVerificationSchema.validate(req.body);

		if (error) {
			throw new InvalidPayloadError({ reason: error.message });
		}

		await new UserIdentitiesService({
			accountability: req.accountability,
			schema: req.schema,
		}).requestIdentityVerification(
			req.accountability.user,
			req.params['identity']!,
			value?.verification_url ?? null,
		);

		return next();
	}),
	respond,
);

/** Point 20 A: the mailed token comes back, verifying its address */
router.get(
	'/identities/verify-email',
	asyncHandler(async (req, _res, next) => {
		const { error, value } = verificationTokenSchema.validate(req.query['token']);

		if (error) {
			throw new InvalidTokenError();
		}

		await new UserIdentitiesService({ accountability: null, schema: req.schema })
			.verifyEmailIdentity(value);

		return next();
	}),
	respond,
);

router.patch(
	'/me/identities/:identity',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const service = new UserIdentitiesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.updateAccountIdentity(
			req.accountability.user,
			req.params['identity']!,
			req.body ?? {},
		);

		return next();
	}),
	respond,
);

router.delete(
	'/me/identities/:identity',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const service = new UserIdentitiesService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.removeAccountIdentity(
			req.accountability.user,
			req.params['identity']!,
		);

		return next();
	}),
	respond,
);

router.delete(
	'/:pk',
	asyncHandler(async (req, _res, next) => {
		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.deleteOne(req.params['pk']!);

		return next();
	}),
	respond,
);

const inviteSchema = Joi.object({
	email: Joi.alternatives(Joi.string().email(), Joi.array().items(Joi.string().email())).required(),
	role: Joi.string().uuid({ version: 'uuidv4' }).required(),
	invite_url: Joi.string().uri(),
});

router.post(
	'/invite',
	asyncHandler(async (req, _res, next) => {
		const { error } = inviteSchema.validate(req.body);
		if (error) throw new InvalidPayloadError({ reason: error.message });

		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.inviteUser(req.body.email, req.body.role, req.body.invite_url || null);
		return next();
	}),
	respond,
);

const acceptInviteSchema = Joi.object({
	token: Joi.string().required(),
	password: Joi.string().required(),
});

router.post(
	'/invite/accept',
	asyncHandler(async (req, _res, next) => {
		const { error } = acceptInviteSchema.validate(req.body);
		if (error) throw new InvalidPayloadError({ reason: error.message });

		const service = new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.acceptInvite(req.body.token, req.body.password);
		return next();
	}),
	respond,
);

router.post(
	'/me/tfa/generate/',
	asyncHandler(async (req, res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const service = new TFAService({
			accountability: req.accountability,
			schema: req.schema,
		});

		// 157 A: the password still passes, a fresh proof passes an SSO account
		if (req.body.password) {
			await new AuthenticationService({
				accountability: req.accountability,
				schema: req.schema,
			}).verifyPassword(req.accountability.user, req.body.password);
		}
		else {
			await refuseStaleReauthentication(
				getDatabase(),
				req.accountability,
				[req.accountability.user],
			);
		}

		const { url, secret } = await service.generateTFA(req.accountability.user);

		res.locals['payload'] = { data: { secret, otpauth_url: url } };
		return next();
	}),
	respond,
);

router.post(
	'/me/tfa/enable/',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		if (!req.body.secret) {
			throw new InvalidPayloadError({ reason: `"secret" is required` });
		}

		if (!req.body.otp) {
			throw new InvalidPayloadError({ reason: `"otp" is required` });
		}

		const service = new TFAService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.enableTFA(req.accountability.user, req.body.otp, req.body.secret);

		return next();
	}),
	respond,
);

router.post(
	'/me/tfa/disable',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		if (!req.body.otp) {
			throw new InvalidPayloadError({ reason: `"otp" is required` });
		}

		const service = new TFAService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const otpValid = await service.verifyOTP(req.accountability.user, req.body.otp);

		if (otpValid === false) {
			throw new InvalidPayloadError({ reason: `"otp" is invalid` });
		}

		await service.disableTFA(req.accountability.user);
		return next();
	}),
	respond,
);

router.post(
	'/:pk/tfa/disable',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		if (!req.accountability.admin || !req.params['pk']) {
			throw new ForbiddenError({
				reason: `You are not allowed to disable TFA for this user`,
			});
		}

		const service = new TFAService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.disableTFA(req.params['pk']);
		return next();
	}),
	respond,
);

const registerSchema = Joi.object<RegisterUserInput>({
	email: Joi.string().email().required(),
	password: Joi.string().required(),
	verification_url: Joi.string().uri(),
	first_name: Joi.string(),
	last_name: Joi.string(),
});

router.post(
	'/register/email',
	checkRateLimit,
	asyncHandler(async (req, _res, next) => {
		const { error, value } = registerSchema.validate(req.body);
		if (error) throw new InvalidPayloadError({ reason: error.message });

		const usersService = new UsersService({ accountability: null, schema: req.schema });
		await usersService.registerUser(value);

		return next();
	}),
	respond,
);

router.get(
	'/register/verify-email',
	asyncHandler(async (req, res, _next) => {
		const { error, value } = verificationTokenSchema.validate(req.query['token']);

		if (error) {
			throw new InvalidTokenError();
		}

		const service = new UsersService({ accountability: null, schema: req.schema });
		const id = await service.verifyRegistration(value);

		return res.redirect(`/admin/users/${id}`);
	}),
	respond,
);

/**
 * Mounts each provider's link and register routers, once the providers are
 * registered: a provider whose protocol its AUTH_<P>_PRESET sets has none at
 * module load. Point 4 A, a link starts at `/users/me/identities/<provider>`;
 * point 31 B, a register at `/users/register/<provider>`.
 */
export function mountLinkAndRegisterRouters(): void {
	for (const authProvider of getAuthProviders()) {
		for (const flowPurpose of ['link', 'register'] as const) {
			// Point 29.2 A: saml's is the start alone, the IdP answers at the
			// login's ACS; a protocol with no such flow gives none
			const identityRouter = findAuthProtocol(authProvider.protocol)
				?.createRouter(authProvider.name, flowPurpose);

			if (identityRouter === undefined) {
				continue;
			}

			const mountPath = flowPurpose === 'link'
				? `/me/identities/${authProvider.name}`
				: `/register/${authProvider.name}`;

			// #782: the sso callback and the ldap POST create the account, so each
			// spends the budget of `/register/email` before the router answers.
			// Ruling 68 A: past it, the callback redirects to the login page.
			if (flowPurpose === 'register') {
				router.get(`${mountPath}/callback`, checkRegistrationCallbackLimit);
				router.post(mountPath, checkRateLimit);
			}

			router.use(mountPath, identityRouter);
		}
	}
}

export default router;
