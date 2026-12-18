import { flatten as e } from "flat";
import { Issuer as t, custom as n, errors as i, generators as o } from "openid-client";
var r = Object.create, a = Object.defineProperty, s = Object.getOwnPropertyDescriptor, c = Object.getOwnPropertyNames, l = Object.getPrototypeOf, d = Object.prototype.hasOwnProperty, u = (e, t) => () => (t || (e((t = { exports: {} }).exports, t), e = null), t.exports), f = (e, t, n) => (n = null != e ? r(l(e)) : {}, ((e, t, n, i) => {
	if (t && "object" == typeof t || "function" == typeof t) for (var o, r = c(t), l = 0, u = r.length; l < u; l++) o = r[l], d.call(e, o) || o === n || a(e, o, {
		get: ((e) => t[e]).bind(null, o),
		enumerable: !(i = s(t, o)) || i.enumerable
	});
	return e;
})(!t && e && e.__esModule && d.call(e, "default") ? n : a(n, "default", {
	value: e,
	enumerable: !0
}), e));
const p = [
	"ASSETS_CONTENT_SECURITY_POLICY_",
	"CACHE_",
	"CONTENT_SECURITY_POLICY_",
	"CORS_",
	"DB_",
	"EXTENSIONS_",
	"FLOWS_",
	"GRAPHQL_",
	"HASH_",
	"HSTS_",
	"LOGGER_",
	"MARKETPLACE_",
	"METRICS_",
	"MIGRATIONS_",
	"PRESSURE_LIMITER_",
	"PROCESSES_",
	"QUERY_AUDIT_",
	"RATE_LIMITER_",
	"RETENTION_",
	"SERVER_",
	"TUS_",
	"WEBSOCKETS_"
], m = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_$/;
const v = "scalabus/1";
function I(e) {
	const t = /* @__PURE__ */ new Set();
	for (const { name: n } of e) {
		if (t.has(n)) throw new Error(`Bundle entries repeat the name ${JSON.stringify(n)}`);
		t.add(n);
	}
}
f(u((e, t) => {
	var n = 1e3, i = 60 * n, o = 60 * i, r = 24 * o, a = 7 * r, s = 365.25 * r;
	function c(e, t, n, i) {
		var o = t >= 1.5 * n;
		return Math.round(e / n) + " " + i + (o ? "s" : "");
	}
	t.exports = function(e, t) {
		t = t || {};
		var l, d, u = typeof e;
		if ("string" === u && e.length > 0) return function(e) {
			if ((e = String(e)).length > 100) return;
			var t = /^(-?(?:\d+)?\.?\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i.exec(e);
			if (!t) return;
			var c = parseFloat(t[1]);
			switch ((t[2] || "ms").toLowerCase()) {
				case "years":
				case "year":
				case "yrs":
				case "yr":
				case "y": return c * s;
				case "weeks":
				case "week":
				case "w": return c * a;
				case "days":
				case "day":
				case "d": return c * r;
				case "hours":
				case "hour":
				case "hrs":
				case "hr":
				case "h": return c * o;
				case "minutes":
				case "minute":
				case "mins":
				case "min":
				case "m": return c * i;
				case "seconds":
				case "second":
				case "secs":
				case "sec":
				case "s": return c * n;
				case "milliseconds":
				case "millisecond":
				case "msecs":
				case "msec":
				case "ms": return c;
				default: return;
			}
		}(e);
		if ("number" === u && isFinite(e)) return t.long ? (l = e, (d = Math.abs(l)) >= r ? c(l, d, r, "day") : d >= o ? c(l, d, o, "hour") : d >= i ? c(l, d, i, "minute") : d >= n ? c(l, d, n, "second") : l + " ms") : function(e) {
			var t = Math.abs(e);
			return t >= r ? Math.round(e / r) + "d" : t >= o ? Math.round(e / o) + "h" : t >= i ? Math.round(e / i) + "m" : t >= n ? Math.round(e / n) + "s" : e + "ms";
		}(e);
		throw new Error("val is not a non-empty string or a valid number. val=" + JSON.stringify(e));
	};
})(), 1);
const y = (e, t, n = 500) => class extends Error {
	name = "DirectusError";
	extensions;
	code = e.toUpperCase();
	status = n;
	constructor(e, n) {
		super("string" == typeof t ? t : t(e), n), this.extensions = e;
	}
	toString() {
		return `${this.name} [${this.code}]: ${this.message}`;
	}
};
let T = function(e) {
	return e.AccountLoginRequired = "ACCOUNT_LOGIN_REQUIRED", e.AddressNotProvided = "ADDRESS_NOT_PROVIDED", e.AddressNotVouched = "ADDRESS_NOT_VOUCHED", e.AddressOnOtherAccount = "ADDRESS_ON_OTHER_ACCOUNT", e.ContainsNullValues = "CONTAINS_NULL_VALUES", e.ContentTooLarge = "CONTENT_TOO_LARGE", e.DatabasePoolExhausted = "DATABASE_POOL_EXHAUSTED", e.Forbidden = "FORBIDDEN", e.IllegalAssetTransformation = "ILLEGAL_ASSET_TRANSFORMATION", e.Internal = "INTERNAL_SERVER_ERROR", e.InvalidCredentials = "INVALID_CREDENTIALS", e.InvalidForeignKey = "INVALID_FOREIGN_KEY", e.InvalidIp = "INVALID_IP", e.InvalidOtp = "INVALID_OTP", e.InvalidPayload = "INVALID_PAYLOAD", e.InvalidProvider = "INVALID_PROVIDER", e.InvalidAuthProviderConfig = "INVALID_AUTH_PROVIDER_CONFIG", e.InvalidQuery = "INVALID_QUERY", e.InvalidToken = "INVALID_TOKEN", e.ItemNotFound = "ITEM_NOT_FOUND", e.LimitExceeded = "LIMIT_EXCEEDED", e.MethodNotAllowed = "METHOD_NOT_ALLOWED", e.NotNullViolation = "NOT_NULL_VIOLATION", e.OutOfDate = "OUT_OF_DATE", e.RangeNotSatisfiable = "RANGE_NOT_SATISFIABLE", e.ReauthenticationRequired = "REAUTHENTICATION_REQUIRED", e.RecordNotUnique = "RECORD_NOT_UNIQUE", e.RequestsExceeded = "REQUESTS_EXCEEDED", e.RouteNotFound = "ROUTE_NOT_FOUND", e.ServiceUnavailable = "SERVICE_UNAVAILABLE", e.TokenExpired = "TOKEN_EXPIRED", e.UnexpectedResponse = "UNEXPECTED_RESPONSE", e.UnprocessableContent = "UNPROCESSABLE_CONTENT", e.UnsupportedMediaType = "UNSUPPORTED_MEDIA_TYPE", e.UserSuspended = "USER_SUSPENDED", e.ValueOutOfRange = "VALUE_OUT_OF_RANGE", e.ValueTooLong = "VALUE_TOO_LONG", e;
}({});
T.ContainsNullValues, T.ContentTooLarge;
const S = (T.DatabasePoolExhausted, T.Forbidden, T.RequestsExceeded, T.IllegalAssetTransformation, T.Internal, y(T.InvalidCredentials, "Invalid user credentials.", 401)), R = (T.InvalidForeignKey, T.InvalidIp, T.InvalidOtp, T.InvalidPayload, y(T.InvalidAuthProviderConfig, "Invalid config.", 503)), A = y(T.InvalidProvider, "Invalid provider.", 403), C = (T.InvalidQuery, y(T.InvalidToken, "Invalid token.", 403)), $ = (T.ItemNotFound, T.LimitExceeded, T.MethodNotAllowed, T.NotNullViolation, T.OutOfDate, T.RangeNotSatisfiable, T.ReauthenticationRequired, T.RecordNotUnique, T.RouteNotFound, y(T.ServiceUnavailable, ({ service: e, reason: t }) => `Service "${e}" is unavailable. ${t}.`, 503)), w = (T.TokenExpired, T.UnexpectedResponse, T.UnprocessableContent, T.UnsupportedMediaType, T.UserSuspended, T.ValueOutOfRange, T.ValueTooLong, "openid profile email"), U = /* @__PURE__ */ new Set([
	"iss",
	"aud",
	"azp",
	"exp",
	"iat",
	"nbf",
	"auth_time",
	"nonce",
	"acr",
	"amr",
	"at_hash",
	"c_hash",
	"sid",
	"jti"
]);
var D = function(e) {
	if (Array.isArray(e)) return I(e), {
		format: v,
		entries: e
	};
	I(e.entries), function({ prefix: e, vars: t }) {
		if (!m.test(e)) throw new Error(`Env prefix ${JSON.stringify(e)} must be upper case words, each ending in one "_", like "SUBSCRIPTIONS_" or "SUBSCRIPTIONS_STRIPE_"`);
		if (p.some((t) => t === e)) throw new Error(`Env prefix ${JSON.stringify(e)} is core's.`);
		for (const n of Object.keys(t)) {
			if (n.endsWith("_")) throw new Error(`Env variable ${JSON.stringify(n)} must not end with "_"`);
			if (!n.startsWith(e)) throw new Error(`Env variable ${JSON.stringify(n)} is not named under its prefix ${JSON.stringify(e)}`);
		}
	}(e.env);
	const t = {
		prefix: e.env.prefix,
		vars: e.env.vars
	};
	return {
		format: v,
		entries: e.entries.map((e) => ({
			...e,
			env: e.env ?? t
		}))
	};
}([function(e, t) {
	if ("function" != typeof t) throw new Error(`Auth protocol entry ${JSON.stringify(e)} gives ${JSON.stringify(typeof t)} instead of a factory`);
	return {
		type: "auth-protocol",
		name: e,
		config: t
	};
}("openid", function(r) {
	const { auth: a, logger: s } = r, c = (e, t) => e instanceof i.OPError ? "invalid_grant" === e.error ? (s.warn(e, `[openid:${t}] Invalid grant`), new C()) : (s.warn(e, `[openid:${t}] Unknown OP error`), new $({
		service: "openid",
		reason: "Service returned unexpected response: ".concat(e.error_description)
	})) : e instanceof i.RPError ? (s.warn(e, `[openid:${t}] Unknown RP error`), new S()) : (s.warn(e, `[openid:${t}] Unknown error`), e);
	class l extends a.PasswordAuthProtocol {
		client;
		redirectUrl;
		config;
		roleMap;
		constructor(e, t) {
			super(e, t);
			const { issuerUrl: n, clientId: i, clientSecret: o, clientPrivateKeys: r, clientTokenEndpointAuthMethod: c, provider: l, issuerDiscoveryMustSucceed: d } = t;
			if (!(n && i && (o || "private_key_jwt" === c && r) && l)) throw s.error(`[openid:${l}] Invalid provider config`), new R({ provider: l });
			this.redirectUrl = a.toCallbackUrl(l, "login"), this.config = t, this.roleMap = {};
			const u = this.config.roleMapping;
			if (u && (this.roleMap = u), u instanceof Array) throw s.error(`[openid:${l}] Expected a JSON-Object as role mapping, got an Array instead. Make sure you declare the variable with 'json:' prefix.`), new A();
			this.client = null, this.getClient().catch((e) => {
				s.error(e, `[openid:${l}] Failed to fetch provider config`), !1 !== d && (s.error(`[openid:${l}] AUTH_${l.toUpperCase()}_ISSUER_DISCOVERY_MUST_SUCCEED is enabled and discovery failed, exiting`), process.exit(1));
			});
		}
		async getClient() {
			if (this.client) return this.client;
			const { issuerUrl: e, clientId: i, clientSecret: o, clientPrivateKeys: r, clientTokenEndpointAuthMethod: c, provider: l } = this.config, d = "private_key_jwt" === c, u = `AUTH_${l.toUpperCase()}`, f = a.getConfigFromEnv(`${u}_CLIENT_HTTP_`);
			f && (t[n.http_options] = (e, t) => ({
				...t,
				...f
			}));
			const p = await t.discover(e);
			if (!p.metadata.response_types_supported?.includes("code")) throw s.error(`[openid:${l}] OpenID provider does not support required code flow`), new R({ provider: l });
			const _ = new p.Client({
				client_id: i,
				...!d && { client_secret: o },
				redirect_uris: a.FLOW_PURPOSES.map((e) => a.toCallbackUrl(this.config.provider, e)),
				response_types: ["code"],
				...a.getConfigFromEnv(`${u}_CLIENT_`, {
					omitKey: [
						`${u}_CLIENT_ID`,
						`${u}_CLIENT_SECRET`,
						`${u}_CLIENT_PRIVATE_KEYS`
					],
					omitPrefix: [`${u}_CLIENT_HTTP_`],
					type: "underscore"
				})
			}, d ? { keys: r } : void 0);
			return f && (_[n.http_options] = (e, t) => ({
				...t,
				...f
			})), this.client = _, _;
		}
		generateCodeVerifier() {
			return o.codeVerifier();
		}
		async generateAuthUrl(e, t = !1, n = "login") {
			const { plainCodeChallenge: i } = this.config;
			try {
				const r = await this.getClient(), s = i ? e : o.codeChallenge(e);
				return r.authorizationUrl({
					scope: this.config.scope ?? w,
					access_type: "offline",
					prompt: t ? "consent" : void 0,
					..."object" == typeof this.config.params ? this.config.params : {},
					..."link" === n && { prompt: "login" },
					..."reauthenticate" === n && {
						prompt: "login",
						max_age: 0
					},
					redirect_uri: a.toCallbackUrl(this.config.provider, n),
					code_challenge: s,
					code_challenge_method: i ? "plain" : "S256",
					state: s,
					nonce: s
				});
			} catch (e) {
				throw c(e, this.config.provider);
			}
		}
		async getIdentity(t, n) {
			if (!t.code || !t.codeVerifier || !t.state) throw s.warn(`[openid:${this.config.provider}] No code, codeVerifier or state in payload`), new S();
			const { plainCodeChallenge: i } = this.config;
			let r, l;
			try {
				const e = await this.getClient(), s = i ? t.codeVerifier : o.codeChallenge(t.codeVerifier);
				r = await e.callback(a.toCallbackUrl(this.config.provider, n.purpose), {
					code: t.code,
					state: t.state,
					iss: t.iss
				}, {
					code_verifier: t.codeVerifier,
					state: s,
					nonce: s
				}), l = r.claims(), e.issuer.metadata.userinfo_endpoint && (l = {
					...l,
					...await e.userinfo(r.access_token)
				});
			} catch (e) {
				throw c(e, this.config.provider);
			}
			let d = this.config.defaultRoleId;
			const u = this.config.groupClaimName ?? "groups", f = l[u];
			let p = [];
			if (Array.isArray(f) ? p = f : "string" == typeof f && f ? p = f.split(",") : f && (p = [f]), p.length > 0) {
				const e = Object.keys(this.roleMap).find((e) => p.includes(e));
				void 0 !== e && (d = this.roleMap[e]);
			} else Object.keys(this.roleMap).length > 0 && s.debug(`[openid:${this.config.provider}] Configured group claim with name "${u}" does not exist or is empty.`);
			const _ = e(l), { provider: h, identifierKey: E, allowPublicRegistration: g, syncUserInfo: m } = this.config, v = _.email ? String(_.email) : void 0, I = _[E ?? "sub"], O = I ? String(I) : v;
			if (!O) throw s.warn(`[openid:${h}] Failed to find user identifier for provider "${h}"`), new S();
			const y = {
				provider: h,
				first_name: _.given_name,
				last_name: _.family_name,
				email: v,
				external_identifier: O,
				role: d,
				auth_data: r.refresh_token && JSON.stringify({ refreshToken: r.refresh_token })
			}, T = { auth_data: y.auth_data };
			return this.config.roleMapping && (T.role = d), m && (T.first_name = y.first_name, T.last_name = y.last_name, T.email = y.email), await a.resolveSsoIdentity({
				knex: this.knex,
				schema: this.schema
			}, {
				logPrefix: `[openid:${h}]`,
				provider: h,
				identifier: O,
				email: v,
				requireVerifiedEmail: !1 !== this.config.requireVerifiedEmail,
				emailVerifiedClaim: _.email_verified,
				..."number" == typeof l.auth_time && { authTime: l.auth_time },
				userInfo: e(Object.fromEntries(Object.entries(l).filter(([e]) => !U.has(e)))),
				scope: r.scope ?? this.config.scope ?? w,
				updatePayload: T,
				createPayload: y,
				hookMeta: {
					identifier: O,
					provider: this.config.provider,
					providerPayload: {
						accessToken: r.access_token,
						idToken: r.id_token,
						userInfo: _
					}
				},
				allowPublicRegistration: g
			}, n);
		}
		async login(e) {
			return this.refresh(e);
		}
		async refresh(e) {
			let t = e.identity?.auth_data;
			if ("string" == typeof t) try {
				t = JSON.parse(t, (e, t) => "__proto__" === e ? void 0 : t);
			} catch {
				s.warn(`[openid:${this.config.provider}] Session data isn't valid JSON: ${t}`);
			}
			if (t?.refreshToken) try {
				const n = await (await this.getClient()).refresh(t.refreshToken);
				n.refresh_token && e.identity && await a.updateIdentityAuthData({
					knex: this.knex,
					schema: this.schema
				}, e.identity.id, JSON.stringify({ refreshToken: n.refresh_token }));
			} catch (e) {
				throw c(e, this.config.provider);
			}
		}
	}
	return {
		protocolClass: l,
		createRouter: (e, t) => a.createSsoAuthRouter(e, "openid", t)
	};
})]);
export { D as default };
