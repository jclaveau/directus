import {
	ErrorCode,
	ForbiddenError,
	InvalidCredentialsError,
	InvalidPayloadError,
	isDirectusError,
} from '@directus/errors';
import type { PrimaryKey, RegisterUserInput } from '@directus/types';
import express from 'express';
import Joi from 'joi';
import checkAuthRateLimit from '../middleware/rate-limiter-auth.js';
import checkRateLimit, {
	checkRegistrationCallbackLimit,
} from '../middleware/rate-limiter-registration.js';
import { respond } from '../middleware/respond.js';
import useCollection from '../middleware/use-collection.js';
import { validateBatch } from '../middleware/validate-batch.js';
import { scopedCachePurgeEnabled } from '../scoped-cache/index.js';
import {
	refuseAddressProofOfOtherBrowser,
} from '../auth/utils/address-proof-cookie.js';
import {
	proveAccountPassword,
	proveAccountUser,
} from '../auth/utils/prove-account-user.js';
import { AddressProofsService } from '../services/address-proofs.js';
import { MetaService } from '../services/meta.js';
import { TFAService } from '../services/tfa.js';
import { UserEmailsService } from '../services/user-emails.js';
import { UserIdentitiesService } from '../services/user-identities.js';
import { UsersService } from '../services/users.js';
import { findAuthProtocol } from '../auth/protocol-registry.js';
import { listAddressProvingProviders } from '../auth/utils/mail-domain.js';
import asyncHandler from '../utils/async-handler.js';
import { getAuthProviders } from '../utils/get-auth-providers.js';
import { getIPFromReq } from '../utils/get-ip-from-req.js';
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
			// A refused field the app asked by name is a 403, as on /users/<id>: an
			// { id } answer would drop every other field unsaid.
			const asksIdOrEverything = (req.sanitizedQuery.fields ?? ['*'])
				.every((field) => {
					return field === 'id' || field === '*';
				});

			if (isDirectusError(error, ErrorCode.Forbidden) && asksIdOrEverything) {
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

const addAddressSchema = Joi.object<{
	address: string;
	verification_url?: string;
}>({
	address: Joi.string().email()
		.required(),
	verification_url: Joi.string().uri(),
});

/**
 * 179.1 A: mails the address a link to `verification_url` when given (point
 * 132 A), and writes no row: the click does. An address the account holds
 * unverified is mailed again.
 */
router.post(
	'/me/emails',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const { address, verification_url }
			= validateBody(addAddressSchema, req.body);

		await new AddressProofsService({
			accountability: req.accountability,
			schema: req.schema,
		}).mailAddressVerification(
			req.accountability.user,
			address,
			verification_url ?? null,
		);

		return next();
	}),
	respond,
);

const addressProvingQuerySchema = Joi.object<{ address: string }>({
	address: Joi.string().email()
		.required(),
});

/**
 * 225 B, 227 A: the providers whose login may prove the address, those hosting
 * its mail first, then those vouching an address
 */
router.get(
	'/me/emails/proving-providers',
	asyncHandler(async (req, res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const { address } = validateBody(
			addressProvingQuerySchema,
			{ address: req.query['address'] },
		);

		// `address` is in no cache key
		res.locals['cache'] = false;
		res.locals['payload'] = { data: await listAddressProvingProviders(address) };
		return next();
	}),
	respond,
);

const takeBackProofSchema = Joi.object<{ proof: string }>({
	proof: Joi.string().required(),
});

/** 173.1 A: the address a link or an add proved leaves its account for mine */
router.post(
	'/me/emails/take-back-unverified',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const { proof } = validateBody(takeBackProofSchema, req.body);

		await new AddressProofsService({
			accountability: req.accountability,
			schema: req.schema,
		}).takeBackUnverifiedAddress(proof);

		return next();
	}),
	respond,
);

router.patch(
	'/me/emails/:email',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		await new UserEmailsService({
			accountability: req.accountability,
			schema: req.schema,
		}).updateAccountEmail(
			req.accountability.user,
			req.params['email']!,
			req.body ?? {},
		);

		return next();
	}),
	respond,
);

router.delete(
	'/me/emails/:email',
	asyncHandler(async (req, _res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		await new UserEmailsService({
			accountability: req.accountability,
			schema: req.schema,
		}).removeAccountEmail(req.accountability.user, req.params['email']!);

		return next();
	}),
	respond,
);

const verifyAddressSchema = Joi.object<{
	token: string;
	password?: string;
	otp?: string;
}>({
	token: Joi.string().required(),
	password: Joi.string(),
	otp: Joi.string(),
});

/**
 * 185 A: the token a link mailed verifies its address, for the account's
 * session or its password
 */
router.post(
	'/emails/verify',
	checkAuthRateLimit,
	asyncHandler(async (req, _res, next) => {
		const {
			token,
			password,
			otp,
		} = validateBody(verifyAddressSchema, req.body);

		await new AddressProofsService({
			accountability: req.accountability,
			schema: req.schema,
		}).verifyAddress(token, password ?? null, otp);

		return next();
	}),
	respond,
);

const verifyProvenAddressSchema = Joi.object<{
	proof: string;
	password?: string;
	otp?: string;
}>({
	proof: Joi.string().required(),
	password: Joi.string(),
	otp: Joi.string(),
});

/**
 * 173.1 A: the account holding the proven address logs in to keep it, the SSO
 * identity that proved it joining
 */
router.post(
	'/emails/verify-proven',
	checkAuthRateLimit,
	asyncHandler(async (req, _res, next) => {
		const {
			proof,
			password,
			otp,
		} = validateBody(verifyProvenAddressSchema, req.body);

		refuseAddressProofOfOtherBrowser(req, proof);

		await new AddressProofsService({
			accountability: req.accountability,
			schema: req.schema,
		}).verifyProvenAddress(proof, password ?? null, otp);

		return next();
	}),
	respond,
);

/** 186: an admin adds an address, its owner proves it by the mailed link */
router.post(
	'/:pk/emails',
	asyncHandler(async (req, _res, next) => {
		if (req.accountability?.admin !== true) {
			throw new ForbiddenError();
		}

		const { address, verification_url }
			= validateBody(addAddressSchema, req.body);

		const userId = req.params['pk']!;

		// An unknown account is refused before a mail leaves
		await new UsersService({
			accountability: req.accountability,
			schema: req.schema,
		}).readOne(userId, { fields: ['id'] });

		await new AddressProofsService({
			accountability: req.accountability,
			schema: req.schema,
		}).mailAddressVerification(userId, address, verification_url ?? null);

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

// 11 A: each password guess spends the login budget
router.post(
	'/me/tfa/generate/',
	checkAuthRateLimit,
	asyncHandler(async (req, res, next) => {
		if (!req.accountability?.user) {
			throw new InvalidCredentialsError();
		}

		const service = new TFAService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await proveAccountUser(
			req.accountability,
			req.accountability.user,
			req.schema,
			req.body.password,
			req.body.otp,
		);

		const { url, secret } = await service.generateTFA(req.accountability.user);

		res.locals['payload'] = { data: { secret, otpauth_url: url } };
		return next();
	}),
	respond,
);

// 313 A: each password guess spends the login budget
router.post(
	'/me/tfa/enable/',
	checkAuthRateLimit,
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

		// 313 A: a stolen session would lock the owner out with a TFA of its own;
		// `otp` checks the new secret, an account with TFA is refused below
		await proveAccountPassword(
			req.accountability,
			req.accountability.user,
			req.schema,
			req.body.password,
		);

		await service.enableTFA(req.accountability.user, req.body.otp, req.body.secret);

		return next();
	}),
	respond,
);

// 199 A: each OTP guess spends the login budget
router.post(
	'/me/tfa/disable',
	checkAuthRateLimit,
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
		await usersService.registerUser(value, getIPFromReq(req));

		return next();
	}),
	respond,
);

const registerProvenAddressSchema = Joi.object<{
	proof: string;
	password?: string;
}>({
	proof: Joi.string().required(),
	password: Joi.string(),
});

/**
 * 173.1 A, 187 A: a new account for the one who proved an address an account
 * holds unverified, in the browser the proof was opened in (463 A)
 */
router.post(
	'/register/proven-address',
	checkRateLimit,
	asyncHandler(async (req, res, next) => {
		const {
			proof,
			password,
		} = validateBody(registerProvenAddressSchema, req.body);

		refuseAddressProofOfOtherBrowser(req, proof);

		const userId = await new AddressProofsService({
			accountability: null,
			schema: req.schema,
		}).registerProvenAddress(proof, password ?? null, getIPFromReq(req));

		res.locals['payload'] = { data: { id: userId } };

		return next();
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

function validateBody<T>(bodySchema: Joi.ObjectSchema<T>, body: unknown): T {
	const { error, value } = bodySchema.validate(body ?? {});

	if (error) {
		throw new InvalidPayloadError({ reason: error.message });
	}

	return value;
}

export default router;
