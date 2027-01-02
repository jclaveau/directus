import { REFRESH_COOKIE_OPTIONS, SESSION_COOKIE_OPTIONS } from "../../constants.js";
import async_handler_default from "../../utils/async-handler.js";
import { getIPFromReq } from "../../utils/get-ip-from-req.js";
import { EMAIL_IDENTITY_KIND } from "../utils/stored-user-identities.js";
import rate_limiter_auth_default from "../../middleware/rate-limiter-auth.js";
import { fetchEmailByAddress } from "../utils/stored-user-emails.js";
import { stall } from "../../utils/stall.js";
import { AuthenticationService } from "../../services/authentication.js";
import { createDefaultAccountability } from "../../permissions/utils/create-default-accountability.js";
import { respond } from "../../middleware/respond.js";
import { AuthProtocol } from "../auth.js";
import { useEnv } from "@directus/env";
import { InvalidCredentialsError, InvalidPayloadError } from "@directus/errors";
import { Router } from "express";
import argon2 from "argon2";
import Joi from "joi";
import { performance } from "node:perf_hooks";

//#region src/auth/protocols/password.ts
var PasswordAuthProtocol = class PasswordAuthProtocol extends AuthProtocol {
	constructor(options, config) {
		super(options, config);
		if (new.target === PasswordAuthProtocol) this.identityKind = EMAIL_IDENTITY_KIND;
	}
	async getLoginAccount(payload, options) {
		if (this.identityKind !== EMAIL_IDENTITY_KIND) return await super.getLoginAccount(payload, options);
		const loginEmail = payload["email"] ? await fetchEmailByAddress(this.knex, payload["email"]) : void 0;
		if (loginEmail === void 0) throw new InvalidCredentialsError();
		return {
			userId: loginEmail.user,
			identity: null
		};
	}
	/** 168 A: a password account has no identity */
	async getIdentity(_payload, _options) {
		throw new InvalidCredentialsError();
	}
	async verify(user, password) {
		if (!user.password || !await argon2.verify(user.password, password)) throw new InvalidCredentialsError();
	}
	async login(user, payload) {
		await this.verify(user, payload["password"]);
	}
};
function createPasswordAuthRouter(provider) {
	const env = useEnv();
	const router = Router();
	const userLoginSchema = Joi.object({
		email: Joi.string().email().required(),
		password: Joi.string().required(),
		mode: Joi.string().valid("cookie", "json", "session"),
		otp: Joi.string()
	}).unknown();
	router.post("/", rate_limiter_auth_default, async_handler_default(async (req, res, next) => {
		const STALL_TIME = env["LOGIN_STALL_TIME"];
		const timeStart = performance.now();
		const accountability = createDefaultAccountability({ ip: getIPFromReq(req) });
		const userAgent = req.get("user-agent")?.substring(0, 1024);
		if (userAgent) accountability.userAgent = userAgent;
		const origin = req.get("origin");
		if (origin) accountability.origin = origin;
		const authenticationService = new AuthenticationService({
			accountability,
			schema: req.schema
		});
		const { error } = userLoginSchema.validate(req.body);
		if (error) {
			await stall(STALL_TIME, timeStart);
			throw new InvalidPayloadError({ reason: error.message });
		}
		const mode = req.body.mode ?? "json";
		const { accessToken, refreshToken, expires } = await authenticationService.login(provider, req.body, {
			session: mode === "session",
			otp: req.body?.otp
		});
		const payload = { expires };
		if (mode === "json") {
			payload.refresh_token = refreshToken;
			payload.access_token = accessToken;
		}
		if (mode === "cookie") {
			res.cookie(env["REFRESH_TOKEN_COOKIE_NAME"], refreshToken, REFRESH_COOKIE_OPTIONS);
			payload.access_token = accessToken;
		}
		if (mode === "session") res.cookie(env["SESSION_COOKIE_NAME"], accessToken, SESSION_COOKIE_OPTIONS);
		res.locals["payload"] = { data: payload };
		return next();
	}), respond);
	return router;
}

//#endregion
export { PasswordAuthProtocol, createPasswordAuthRouter };