import { EMAIL_AUTH_PROVIDER, REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from "../../../constants.js";
import { getIPFromReq } from "../../../utils/get-ip-from-req.js";
import { spendAuthBudget } from "../../../middleware/rate-limiter-auth.js";
import { flushResponseCache } from "../../../scoped-cache/purge.js";
import "../../../scoped-cache/index.js";
import { clearSystemCache, getCache } from "../../../cache.js";
import { generateHash } from "../../../utils/generate-hash.js";
import { getSecret } from "../../../utils/get-secret.js";
import { TFAService } from "../../tfa.js";
import { AuthenticationService } from "../../authentication.js";
import { verifyAccessJWT } from "../../../utils/jwt.js";
import { createDefaultAccountability } from "../../../permissions/utils/create-default-accountability.js";
import { UsersService } from "../../users.js";
import { RevisionsService } from "../../revisions.js";
import isDirectusJWT from "../../../utils/is-directus-jwt.js";
import { GraphQLBigInt } from "../types/bigint.js";
import { spendRegistrationBudget } from "../../../middleware/rate-limiter-registration.js";
import { assertHashWithinInstanceCosts } from "../../../utils/assert-hash-within-instance-costs.js";
import { AddressProofsService } from "../../address-proofs.js";
import { proveAccountPassword, proveAccountUser } from "../../../auth/utils/prove-account-user.js";
import { UtilsService } from "../../utils.js";
import { GraphQLVoid } from "../types/void.js";
import { useEnv } from "@directus/env";
import { ErrorCode, ForbiddenError, InvalidPayloadError, isDirectusError } from "@directus/errors";
import argon2 from "argon2";
import { GraphQLBoolean, GraphQLEnumType, GraphQLID, GraphQLInt, GraphQLNonNull, GraphQLObjectType, GraphQLString } from "graphql";

//#region src/services/graphql/resolvers/system-global.ts
const env = useEnv();
/**
* Globally available mutations
*/
function globalResolvers(gql, schemaComposer) {
	const AuthTokens = schemaComposer.createObjectTC({
		name: "auth_tokens",
		fields: {
			access_token: GraphQLString,
			expires: GraphQLBigInt,
			refresh_token: GraphQLString
		}
	});
	const AuthMode = new GraphQLEnumType({
		name: "auth_mode",
		values: {
			json: { value: "json" },
			cookie: { value: "cookie" },
			session: { value: "session" }
		}
	});
	schemaComposer.Mutation.addFields({
		auth_login: {
			type: AuthTokens,
			args: {
				email: new GraphQLNonNull(GraphQLString),
				password: new GraphQLNonNull(GraphQLString),
				mode: AuthMode,
				otp: GraphQLString
			},
			resolve: async (_, args, { req, res }) => {
				if (req) await /* @__PURE__ */ spendAuthBudget(req, res);
				const accountability = createDefaultAccountability();
				if (req?.ip) accountability.ip = req.ip;
				const userAgent = req?.get("user-agent");
				if (userAgent) accountability.userAgent = userAgent;
				const origin = req?.get("origin");
				if (origin) accountability.origin = origin;
				const authenticationService = new AuthenticationService({
					accountability,
					schema: gql.schema
				});
				const mode = args["mode"] ?? "json";
				const { accessToken, refreshToken, expires } = await authenticationService.login(EMAIL_AUTH_PROVIDER, args, {
					session: mode === "session",
					otp: args?.otp
				});
				const payload = { expires };
				if (mode === "json") {
					payload.refresh_token = refreshToken;
					payload.access_token = accessToken;
				}
				if (mode === "cookie") {
					res?.cookie(env["REFRESH_TOKEN_COOKIE_NAME"], refreshToken, REFRESH_COOKIE_OPTIONS);
					payload.access_token = accessToken;
				}
				if (mode === "session") res?.cookie(env["SESSION_COOKIE_NAME"], accessToken, SESSION_COOKIE_OPTIONS);
				return payload;
			}
		},
		auth_refresh: {
			type: AuthTokens,
			args: {
				refresh_token: GraphQLString,
				mode: AuthMode
			},
			resolve: async (_, args, { req, res }) => {
				const accountability = createDefaultAccountability();
				if (req?.ip) accountability.ip = req.ip;
				const userAgent = req?.get("user-agent");
				if (userAgent) accountability.userAgent = userAgent;
				const origin = req?.get("origin");
				if (origin) accountability.origin = origin;
				const authenticationService = new AuthenticationService({
					accountability,
					schema: gql.schema
				});
				const mode = args["mode"] ?? "json";
				let currentRefreshToken;
				if (mode === "json") currentRefreshToken = args["refresh_token"];
				else if (mode === "cookie") currentRefreshToken = req?.cookies[env["REFRESH_TOKEN_COOKIE_NAME"]];
				else if (mode === "session") {
					const token = req?.cookies[env["SESSION_COOKIE_NAME"]];
					if (isDirectusJWT(token)) currentRefreshToken = verifyAccessJWT(token, getSecret()).session;
				}
				if (!currentRefreshToken) throw new InvalidPayloadError({ reason: `The refresh token is required in either the payload or cookie` });
				const { accessToken, refreshToken, expires } = await authenticationService.refresh(currentRefreshToken, { session: mode === "session" });
				const payload = { expires };
				if (mode === "json") {
					payload.refresh_token = refreshToken;
					payload.access_token = accessToken;
				}
				if (mode === "cookie") {
					res?.cookie(env["REFRESH_TOKEN_COOKIE_NAME"], refreshToken, REFRESH_COOKIE_OPTIONS);
					payload.access_token = accessToken;
				}
				if (mode === "session") res?.cookie(env["SESSION_COOKIE_NAME"], accessToken, SESSION_COOKIE_OPTIONS);
				return payload;
			}
		},
		auth_logout: {
			type: GraphQLBoolean,
			args: {
				refresh_token: GraphQLString,
				mode: AuthMode
			},
			resolve: async (_, args, { req, res }) => {
				const accountability = createDefaultAccountability();
				if (req?.ip) accountability.ip = req.ip;
				const userAgent = req?.get("user-agent");
				if (userAgent) accountability.userAgent = userAgent;
				const origin = req?.get("origin");
				if (origin) accountability.origin = origin;
				const authenticationService = new AuthenticationService({
					accountability,
					schema: gql.schema
				});
				const mode = args["mode"] ?? "json";
				let currentRefreshToken;
				if (mode === "json") currentRefreshToken = args["refresh_token"];
				else if (mode === "cookie") currentRefreshToken = req?.cookies[env["REFRESH_TOKEN_COOKIE_NAME"]];
				else if (mode === "session") {
					const token = req?.cookies[env["SESSION_COOKIE_NAME"]];
					if (isDirectusJWT(token)) currentRefreshToken = verifyAccessJWT(token, getSecret()).session;
				}
				if (!currentRefreshToken) throw new InvalidPayloadError({ reason: `The refresh token is required in either the payload or cookie` });
				await authenticationService.logout(currentRefreshToken);
				if (req?.cookies[env["REFRESH_TOKEN_COOKIE_NAME"]]) res?.clearCookie(env["REFRESH_TOKEN_COOKIE_NAME"], REFRESH_COOKIE_OPTIONS);
				if (req?.cookies[env["SESSION_COOKIE_NAME"]]) res?.clearCookie(env["SESSION_COOKIE_NAME"], SESSION_COOKIE_OPTIONS);
				return true;
			}
		},
		auth_password_request: {
			type: GraphQLBoolean,
			args: {
				email: new GraphQLNonNull(GraphQLString),
				reset_url: GraphQLString
			},
			resolve: async (_, args, { req }) => {
				const accountability = createDefaultAccountability();
				if (req?.ip) accountability.ip = req.ip;
				const userAgent = req?.get("user-agent");
				if (userAgent) accountability.userAgent = userAgent;
				const origin = req?.get("origin");
				if (origin) accountability.origin = origin;
				const service = new UsersService({
					accountability,
					schema: gql.schema
				});
				try {
					await service.requestPasswordReset(args["email"], args["reset_url"] || null);
				} catch (err) {
					if (isDirectusError(err, ErrorCode.InvalidPayload)) throw err;
				}
				return true;
			}
		},
		auth_password_reset: {
			type: GraphQLBoolean,
			args: {
				token: new GraphQLNonNull(GraphQLString),
				password: new GraphQLNonNull(GraphQLString)
			},
			resolve: async (_, args, { req }) => {
				const accountability = createDefaultAccountability({ ip: req ? getIPFromReq(req) : null });
				const userAgent = req?.get("user-agent");
				if (userAgent) accountability.userAgent = userAgent;
				const origin = req?.get("origin");
				if (origin) accountability.origin = origin;
				await new UsersService({
					accountability,
					schema: gql.schema
				}).resetPassword(args["token"], args["password"]);
				return true;
			}
		},
		users_me_tfa_generate: {
			type: new GraphQLObjectType({
				name: "users_me_tfa_generate_data",
				fields: {
					secret: { type: GraphQLString },
					otpauth_url: { type: GraphQLString }
				}
			}),
			args: {
				password: { type: GraphQLString },
				otp: { type: GraphQLString }
			},
			resolve: async (_, args, { req, res }) => {
				if (req) await /* @__PURE__ */ spendAuthBudget(req, res);
				if (!gql.accountability?.user) return null;
				const service = new TFAService({
					accountability: gql.accountability,
					schema: gql.schema
				});
				await proveAccountUser(gql.accountability, gql.accountability.user, gql.schema, args["password"], args["otp"] ?? void 0);
				const { url, secret } = await service.generateTFA(gql.accountability.user);
				return {
					secret,
					otpauth_url: url
				};
			}
		},
		users_me_tfa_enable: {
			type: GraphQLBoolean,
			args: {
				otp: new GraphQLNonNull(GraphQLString),
				secret: new GraphQLNonNull(GraphQLString),
				password: { type: GraphQLString }
			},
			resolve: async (_, args, { req, res }) => {
				if (req) await /* @__PURE__ */ spendAuthBudget(req, res);
				if (!gql.accountability?.user) return null;
				const service = new TFAService({
					accountability: gql.accountability,
					schema: gql.schema
				});
				await proveAccountPassword(gql.accountability, gql.accountability.user, gql.schema, args["password"]);
				await service.enableTFA(gql.accountability.user, args["otp"], args["secret"]);
				return true;
			}
		},
		users_me_tfa_disable: {
			type: GraphQLBoolean,
			args: { otp: new GraphQLNonNull(GraphQLString) },
			resolve: async (_, args, { req, res }) => {
				if (req) await /* @__PURE__ */ spendAuthBudget(req, res);
				if (!gql.accountability?.user) return null;
				const service = new TFAService({
					accountability: gql.accountability,
					schema: gql.schema
				});
				if (await service.verifyOTP(gql.accountability.user, args["otp"]) === false) throw new InvalidPayloadError({ reason: `"otp" is invalid` });
				await service.disableTFA(gql.accountability.user);
				return true;
			}
		},
		utils_random_string: {
			type: GraphQLString,
			args: { length: GraphQLInt },
			resolve: async (_, args) => {
				const { nanoid } = await import("nanoid");
				if (args["length"] !== void 0 && (args["length"] < 1 || args["length"] > 500)) throw new InvalidPayloadError({ reason: `"length" must be between 1 and 500` });
				return nanoid(args["length"] ? args["length"] : 32);
			}
		},
		utils_hash_generate: {
			type: GraphQLString,
			args: { string: new GraphQLNonNull(GraphQLString) },
			resolve: async (_, args) => {
				return await generateHash(args["string"]);
			}
		},
		utils_hash_verify: {
			type: GraphQLBoolean,
			args: {
				string: new GraphQLNonNull(GraphQLString),
				hash: new GraphQLNonNull(GraphQLString)
			},
			resolve: async (_, args) => {
				assertHashWithinInstanceCosts(args["hash"]);
				try {
					return await argon2.verify(args["hash"], args["string"]);
				} catch {
					throw new InvalidPayloadError({ reason: `Invalid "hash" or "string"` });
				}
			}
		},
		utils_sort: {
			type: GraphQLBoolean,
			args: {
				collection: new GraphQLNonNull(GraphQLString),
				item: new GraphQLNonNull(GraphQLID),
				to: new GraphQLNonNull(GraphQLID)
			},
			resolve: async (_, args) => {
				const service = new UtilsService({
					accountability: gql.accountability,
					schema: gql.schema
				});
				const { item, to } = args;
				await service.sort(args["collection"], {
					item,
					to
				});
				return true;
			}
		},
		utils_revert: {
			type: GraphQLBoolean,
			args: { revision: new GraphQLNonNull(GraphQLID) },
			resolve: async (_, args) => {
				await new RevisionsService({
					accountability: gql.accountability,
					schema: gql.schema
				}).revert(args["revision"]);
				return true;
			}
		},
		utils_cache_clear: {
			type: GraphQLVoid,
			resolve: async () => {
				if (gql.accountability?.admin !== true) throw new ForbiddenError();
				const { cache } = getCache();
				await flushResponseCache(cache);
				await clearSystemCache();
			}
		},
		users_invite_accept: {
			type: GraphQLBoolean,
			args: {
				token: new GraphQLNonNull(GraphQLString),
				password: new GraphQLNonNull(GraphQLString)
			},
			resolve: async (_, args) => {
				await new UsersService({
					accountability: gql.accountability,
					schema: gql.schema
				}).acceptInvite(args["token"], args["password"]);
				return true;
			}
		},
		users_register: {
			type: GraphQLBoolean,
			args: {
				email: new GraphQLNonNull(GraphQLString),
				password: new GraphQLNonNull(GraphQLString),
				verification_url: GraphQLString,
				first_name: GraphQLString,
				last_name: GraphQLString
			},
			resolve: async (_, args, { req, res }) => {
				const service = new UsersService({
					accountability: null,
					schema: gql.schema
				});
				const ip = req ? getIPFromReq(req) : null;
				if (req) await spendRegistrationBudget(req, res);
				await service.registerUser({
					email: args.email,
					password: args.password,
					verification_url: args.verification_url,
					first_name: args.first_name,
					last_name: args.last_name
				}, ip);
				return true;
			}
		},
		users_register_verify: {
			type: GraphQLBoolean,
			args: {
				token: new GraphQLNonNull(GraphQLString),
				password: GraphQLString,
				otp: GraphQLString
			},
			resolve: async (_, args, { req, res }) => {
				if (req) await /* @__PURE__ */ spendAuthBudget(req, res);
				await new AddressProofsService({
					accountability: gql.accountability,
					schema: gql.schema
				}).verifyAddress(args.token, args.password ?? null, args.otp ?? void 0);
				return true;
			}
		}
	});
}

//#endregion
export { globalResolvers };