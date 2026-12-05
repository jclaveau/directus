import { flatten as e } from "flat";
import { Issuer as t, custom as n, errors as i, generators as o } from "openid-client";
var r = Object.create, a = Object.defineProperty, s = Object.getOwnPropertyDescriptor, l = Object.getOwnPropertyNames, c = Object.getPrototypeOf, d = Object.prototype.hasOwnProperty, u = (e, t) => () => (t || (e((t = { exports: {} }).exports, t), e = null), t.exports), f = (e, t, n) => (n = null != e ? r(c(e)) : {}, ((e, t, n, i) => {
	if (t && "object" == typeof t || "function" == typeof t) for (var o, r = l(t), c = 0, u = r.length; c < u; c++) o = r[c], d.call(e, o) || o === n || a(e, o, {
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
], g = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_$/;
const m = "scalabus/1";
function I(e) {
	const t = /* @__PURE__ */ new Set();
	for (const { name: n } of e) {
		if (t.has(n)) throw new Error(`Bundle entries repeat the name ${JSON.stringify(n)}`);
		t.add(n);
	}
}
f(u((e, t) => {
	var n = 1e3, i = 60 * n, o = 60 * i, r = 24 * o, a = 7 * r, s = 365.25 * r;
	function l(e, t, n, i) {
		var o = t >= 1.5 * n;
		return Math.round(e / n) + " " + i + (o ? "s" : "");
	}
	t.exports = function(e, t) {
		t = t || {};
		var c, d, u = typeof e;
		if ("string" === u && e.length > 0) return function(e) {
			if ((e = String(e)).length > 100) return;
			var t = /^(-?(?:\d+)?\.?\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i.exec(e);
			if (!t) return;
			var l = parseFloat(t[1]);
			switch ((t[2] || "ms").toLowerCase()) {
				case "years":
				case "year":
				case "yrs":
				case "yr":
				case "y": return l * s;
				case "weeks":
				case "week":
				case "w": return l * a;
				case "days":
				case "day":
				case "d": return l * r;
				case "hours":
				case "hour":
				case "hrs":
				case "hr":
				case "h": return l * o;
				case "minutes":
				case "minute":
				case "mins":
				case "min":
				case "m": return l * i;
				case "seconds":
				case "second":
				case "secs":
				case "sec":
				case "s": return l * n;
				case "milliseconds":
				case "millisecond":
				case "msecs":
				case "msec":
				case "ms": return l;
				default: return;
			}
		}(e);
		if ("number" === u && isFinite(e)) return t.long ? (c = e, (d = Math.abs(c)) >= r ? l(c, d, r, "day") : d >= o ? l(c, d, o, "hour") : d >= i ? l(c, d, i, "minute") : d >= n ? l(c, d, n, "second") : c + " ms") : function(e) {
			var t = Math.abs(e);
			return t >= r ? Math.round(e / r) + "d" : t >= o ? Math.round(e / o) + "h" : t >= i ? Math.round(e / i) + "m" : t >= n ? Math.round(e / n) + "s" : e + "ms";
		}(e);
		throw new Error("val is not a non-empty string or a valid number. val=" + JSON.stringify(e));
	};
})(), 1);
const O = (e, t, n = 500) => class extends Error {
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
	return e.ContainsNullValues = "CONTAINS_NULL_VALUES", e.ContentTooLarge = "CONTENT_TOO_LARGE", e.DatabasePoolExhausted = "DATABASE_POOL_EXHAUSTED", e.Forbidden = "FORBIDDEN", e.IllegalAssetTransformation = "ILLEGAL_ASSET_TRANSFORMATION", e.Internal = "INTERNAL_SERVER_ERROR", e.InvalidCredentials = "INVALID_CREDENTIALS", e.InvalidForeignKey = "INVALID_FOREIGN_KEY", e.InvalidIp = "INVALID_IP", e.InvalidOtp = "INVALID_OTP", e.InvalidPayload = "INVALID_PAYLOAD", e.InvalidProvider = "INVALID_PROVIDER", e.InvalidAuthProviderConfig = "INVALID_AUTH_PROVIDER_CONFIG", e.InvalidQuery = "INVALID_QUERY", e.InvalidToken = "INVALID_TOKEN", e.ItemNotFound = "ITEM_NOT_FOUND", e.LimitExceeded = "LIMIT_EXCEEDED", e.MethodNotAllowed = "METHOD_NOT_ALLOWED", e.NotNullViolation = "NOT_NULL_VIOLATION", e.OutOfDate = "OUT_OF_DATE", e.RangeNotSatisfiable = "RANGE_NOT_SATISFIABLE", e.RecordNotUnique = "RECORD_NOT_UNIQUE", e.RequestsExceeded = "REQUESTS_EXCEEDED", e.RouteNotFound = "ROUTE_NOT_FOUND", e.ServiceUnavailable = "SERVICE_UNAVAILABLE", e.TokenExpired = "TOKEN_EXPIRED", e.UnexpectedResponse = "UNEXPECTED_RESPONSE", e.UnprocessableContent = "UNPROCESSABLE_CONTENT", e.UnsupportedMediaType = "UNSUPPORTED_MEDIA_TYPE", e.UserSuspended = "USER_SUSPENDED", e.ValueOutOfRange = "VALUE_OUT_OF_RANGE", e.ValueTooLong = "VALUE_TOO_LONG", e;
}({});
T.ContainsNullValues, T.ContentTooLarge;
const S = (T.DatabasePoolExhausted, T.Forbidden, T.RequestsExceeded, T.IllegalAssetTransformation, T.Internal, O(T.InvalidCredentials, "Invalid user credentials.", 401)), $ = (T.InvalidForeignKey, T.InvalidIp, T.InvalidOtp, T.InvalidPayload, O(T.InvalidAuthProviderConfig, "Invalid config.", 503)), w = O(T.InvalidProvider, "Invalid provider.", 403), R = (T.InvalidQuery, O(T.InvalidToken, "Invalid token.", 403)), C = (T.ItemNotFound, T.LimitExceeded, T.MethodNotAllowed, T.NotNullViolation, T.OutOfDate, T.RangeNotSatisfiable, T.RecordNotUnique, T.RouteNotFound, O(T.ServiceUnavailable, ({ service: e, reason: t }) => `Service "${e}" is unavailable. ${t}.`, 503)), A = (T.TokenExpired, T.UnexpectedResponse, T.UnprocessableContent, T.UnsupportedMediaType, T.UserSuspended, T.ValueOutOfRange, T.ValueTooLong, "openid profile email");
var U = function(e) {
	if (Array.isArray(e)) return I(e), {
		format: m,
		entries: e
	};
	I(e.entries), function({ prefix: e, vars: t }) {
		if (!g.test(e)) throw new Error(`Env prefix ${JSON.stringify(e)} must be upper case words, each ending in one "_", like "SUBSCRIPTIONS_" or "SUBSCRIPTIONS_STRIPE_"`);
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
		format: m,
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
	const { auth: a, logger: s } = r, l = (e, t) => e instanceof i.OPError ? "invalid_grant" === e.error ? (s.warn(e, `[openid:${t}] Invalid grant`), new R()) : (s.warn(e, `[openid:${t}] Unknown OP error`), new C({
		service: "openid",
		reason: "Service returned unexpected response: ".concat(e.error_description)
	})) : e instanceof i.RPError ? (s.warn(e, `[openid:${t}] Unknown RP error`), new S()) : (s.warn(e, `[openid:${t}] Unknown error`), e);
	class c extends a.PasswordAuthProtocol {
		client;
		redirectUrl;
		config;
		roleMap;
		constructor(e, t) {
			super(e, t);
			const { issuerUrl: n, clientId: i, clientSecret: o, clientPrivateKeys: r, clientTokenEndpointAuthMethod: l, provider: c, issuerDiscoveryMustSucceed: d } = t;
			if (!(n && i && (o || "private_key_jwt" === l && r) && c)) throw s.error(`[openid:${c}] Invalid provider config`), new $({ provider: c });
			this.redirectUrl = a.toCallbackUrl(c, "login"), this.config = t, this.roleMap = {};
			const u = this.config.roleMapping;
			if (u && (this.roleMap = u), u instanceof Array) throw s.error(`[openid:${c}] Expected a JSON-Object as role mapping, got an Array instead. Make sure you declare the variable with 'json:' prefix.`), new w();
			this.client = null, this.getClient().catch((e) => {
				s.error(e, `[openid:${c}] Failed to fetch provider config`), !1 !== d && (s.error(`[openid:${c}] AUTH_${c.toUpperCase()}_ISSUER_DISCOVERY_MUST_SUCCEED is enabled and discovery failed, exiting`), process.exit(1));
			});
		}
		async getClient() {
			if (this.client) return this.client;
			const { issuerUrl: e, clientId: i, clientSecret: o, clientPrivateKeys: r, clientTokenEndpointAuthMethod: l, provider: c } = this.config, d = "private_key_jwt" === l, u = `AUTH_${c.toUpperCase()}`, f = a.getConfigFromEnv(`${u}_CLIENT_HTTP_`);
			f && (t[n.http_options] = (e, t) => ({
				...t,
				...f
			}));
			const p = await t.discover(e);
			if (!p.metadata.response_types_supported?.includes("code")) throw s.error(`[openid:${c}] OpenID provider does not support required code flow`), new $({ provider: c });
			const h = new p.Client({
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
			return f && (h[n.http_options] = (e, t) => ({
				...t,
				...f
			})), this.client = h, h;
		}
		generateCodeVerifier() {
			return o.codeVerifier();
		}
		async generateAuthUrl(e, t = !1, n = "login") {
			const { plainCodeChallenge: i } = this.config;
			try {
				const r = await this.getClient(), s = i ? e : o.codeChallenge(e);
				return r.authorizationUrl({
					scope: this.config.scope ?? A,
					access_type: "offline",
					prompt: t ? "consent" : void 0,
					..."object" == typeof this.config.params ? this.config.params : {},
					..."link" === n && { prompt: "login" },
					redirect_uri: a.toCallbackUrl(this.config.provider, n),
					code_challenge: s,
					code_challenge_method: i ? "plain" : "S256",
					state: s,
					nonce: s
				});
			} catch (e) {
				throw l(e, this.config.provider);
			}
		}
		async getIdentity(t, n) {
			if (!t.code || !t.codeVerifier || !t.state) throw s.warn(`[openid:${this.config.provider}] No code, codeVerifier or state in payload`), new S();
			const { plainCodeChallenge: i } = this.config;
			let r, c;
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
				}), c = r.claims(), e.issuer.metadata.userinfo_endpoint && (c = {
					...c,
					...await e.userinfo(r.access_token)
				});
			} catch (e) {
				throw l(e, this.config.provider);
			}
			let d = this.config.defaultRoleId;
			const u = this.config.groupClaimName ?? "groups", f = c[u];
			let p = [];
			if (Array.isArray(f) ? p = f : "string" == typeof f && f ? p = f.split(",") : f && (p = [f]), p.length > 0) {
				const e = Object.keys(this.roleMap).find((e) => p.includes(e));
				void 0 !== e && (d = this.roleMap[e]);
			} else Object.keys(this.roleMap).length > 0 && s.debug(`[openid:${this.config.provider}] Configured group claim with name "${u}" does not exist or is empty.`);
			const h = e(c), { provider: _, identifierKey: E, allowPublicRegistration: v, syncUserInfo: g } = this.config, m = h.email ? String(h.email) : void 0, I = h[E ?? "sub"], y = I ? String(I) : m;
			if (!y) throw s.warn(`[openid:${_}] Failed to find user identifier for provider "${_}"`), new S();
			const O = {
				provider: _,
				first_name: h.given_name,
				last_name: h.family_name,
				email: m,
				external_identifier: y,
				role: d,
				auth_data: r.refresh_token && JSON.stringify({ refreshToken: r.refresh_token })
			}, T = void 0 !== m && a.isEmailUnverified(this.config, h.email_verified);
			if (T && !I) throw s.warn(`[openid:${_}] Unverified email can't be the identifier for provider ${JSON.stringify(_)}`), new S();
			const N = { auth_data: O.auth_data };
			return this.config.roleMapping && (N.role = d), g && (N.first_name = O.first_name, N.last_name = O.last_name, N.email = O.email), await a.resolveSsoIdentity({
				knex: this.knex,
				schema: this.schema
			}, {
				logPrefix: `[openid:${_}]`,
				provider: _,
				identifier: y,
				email: m,
				emailUnverified: T,
				emailVerifiedClaim: h.email_verified,
				userInfo: h,
				scope: r.scope ?? this.config.scope ?? A,
				updatePayload: N,
				createPayload: O,
				hookMeta: {
					identifier: y,
					provider: this.config.provider,
					providerPayload: {
						accessToken: r.access_token,
						idToken: r.id_token,
						userInfo: h
					}
				},
				allowPublicRegistration: v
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
				throw l(e, this.config.provider);
			}
		}
	}
	return {
		protocolClass: c,
		createRouter: (e, t) => a.createSsoAuthRouter(e, "openid", t)
	};
})]);
export { U as default };
