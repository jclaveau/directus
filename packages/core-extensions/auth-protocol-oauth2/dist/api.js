import { flatten as e } from "flat";
import { Issuer as r, errors as t, generators as o } from "openid-client";
var n = Object.create, i = Object.defineProperty, a = Object.getOwnPropertyDescriptor, s = Object.getOwnPropertyNames, l = Object.getPrototypeOf, d = Object.prototype.hasOwnProperty, c = (e, r) => () => (r || (e((r = { exports: {} }).exports, r), e = null), r.exports), u = (e, r, t) => (t = null != e ? n(l(e)) : {}, ((e, r, t, o) => {
	if (r && "object" == typeof r || "function" == typeof r) for (var n, l = s(r), c = 0, u = l.length; c < u; c++) n = l[c], d.call(e, n) || n === t || i(e, n, {
		get: ((e) => r[e]).bind(null, n),
		enumerable: !(o = a(r, n)) || o.enumerable
	});
	return e;
})(!r && e && e.__esModule && d.call(e, "default") ? t : i(t, "default", {
	value: e,
	enumerable: !0
}), e));
const f = [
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
const E = "scalabus/1";
function m(e) {
	const r = /* @__PURE__ */ new Set();
	for (const { name: t } of e) {
		if (r.has(t)) throw new Error(`Bundle entries repeat the name ${JSON.stringify(t)}`);
		r.add(t);
	}
}
u(c((e, r) => {
	var t = 1e3, o = 60 * t, n = 60 * o, i = 24 * n, a = 7 * i, s = 365.25 * i;
	function l(e, r, t, o) {
		var n = r >= 1.5 * t;
		return Math.round(e / t) + " " + o + (n ? "s" : "");
	}
	r.exports = function(e, r) {
		r = r || {};
		var d, c, u = typeof e;
		if ("string" === u && e.length > 0) return function(e) {
			if ((e = String(e)).length > 100) return;
			var r = /^(-?(?:\d+)?\.?\d+) *(milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i.exec(e);
			if (!r) return;
			var l = parseFloat(r[1]);
			switch ((r[2] || "ms").toLowerCase()) {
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
				case "d": return l * i;
				case "hours":
				case "hour":
				case "hrs":
				case "hr":
				case "h": return l * n;
				case "minutes":
				case "minute":
				case "mins":
				case "min":
				case "m": return l * o;
				case "seconds":
				case "second":
				case "secs":
				case "sec":
				case "s": return l * t;
				case "milliseconds":
				case "millisecond":
				case "msecs":
				case "msec":
				case "ms": return l;
				default: return;
			}
		}(e);
		if ("number" === u && isFinite(e)) return r.long ? (d = e, (c = Math.abs(d)) >= i ? l(d, c, i, "day") : c >= n ? l(d, c, n, "hour") : c >= o ? l(d, c, o, "minute") : c >= t ? l(d, c, t, "second") : d + " ms") : function(e) {
			var r = Math.abs(e);
			return r >= i ? Math.round(e / i) + "d" : r >= n ? Math.round(e / n) + "h" : r >= o ? Math.round(e / o) + "m" : r >= t ? Math.round(e / t) + "s" : e + "ms";
		}(e);
		throw new Error("val is not a non-empty string or a valid number. val=" + JSON.stringify(e));
	};
})(), 1);
const y = (e, r, t = 500) => class extends Error {
	name = "DirectusError";
	extensions;
	code = e.toUpperCase();
	status = t;
	constructor(e, t) {
		super("string" == typeof r ? r : r(e), t), this.extensions = e;
	}
	toString() {
		return `${this.name} [${this.code}]: ${this.message}`;
	}
};
let O = function(e) {
	return e.ContainsNullValues = "CONTAINS_NULL_VALUES", e.ContentTooLarge = "CONTENT_TOO_LARGE", e.DatabasePoolExhausted = "DATABASE_POOL_EXHAUSTED", e.Forbidden = "FORBIDDEN", e.IllegalAssetTransformation = "ILLEGAL_ASSET_TRANSFORMATION", e.Internal = "INTERNAL_SERVER_ERROR", e.InvalidCredentials = "INVALID_CREDENTIALS", e.InvalidForeignKey = "INVALID_FOREIGN_KEY", e.InvalidIp = "INVALID_IP", e.InvalidOtp = "INVALID_OTP", e.InvalidPayload = "INVALID_PAYLOAD", e.InvalidProvider = "INVALID_PROVIDER", e.InvalidAuthProviderConfig = "INVALID_AUTH_PROVIDER_CONFIG", e.InvalidQuery = "INVALID_QUERY", e.InvalidToken = "INVALID_TOKEN", e.ItemNotFound = "ITEM_NOT_FOUND", e.LimitExceeded = "LIMIT_EXCEEDED", e.MethodNotAllowed = "METHOD_NOT_ALLOWED", e.NotNullViolation = "NOT_NULL_VIOLATION", e.OutOfDate = "OUT_OF_DATE", e.RangeNotSatisfiable = "RANGE_NOT_SATISFIABLE", e.RecordNotUnique = "RECORD_NOT_UNIQUE", e.RequestsExceeded = "REQUESTS_EXCEEDED", e.RouteNotFound = "ROUTE_NOT_FOUND", e.ServiceUnavailable = "SERVICE_UNAVAILABLE", e.TokenExpired = "TOKEN_EXPIRED", e.UnexpectedResponse = "UNEXPECTED_RESPONSE", e.UnprocessableContent = "UNPROCESSABLE_CONTENT", e.UnsupportedMediaType = "UNSUPPORTED_MEDIA_TYPE", e.UserSuspended = "USER_SUSPENDED", e.ValueOutOfRange = "VALUE_OUT_OF_RANGE", e.ValueTooLong = "VALUE_TOO_LONG", e;
}({});
O.ContainsNullValues, O.ContentTooLarge;
const S = (O.DatabasePoolExhausted, O.Forbidden, O.RequestsExceeded, O.IllegalAssetTransformation, O.Internal, y(O.InvalidCredentials, "Invalid user credentials.", 401)), C = (O.InvalidForeignKey, O.InvalidIp, O.InvalidOtp, O.InvalidPayload, y(O.InvalidAuthProviderConfig, "Invalid config.", 503)), T = y(O.InvalidProvider, "Invalid provider.", 403), $ = (O.InvalidQuery, y(O.InvalidToken, "Invalid token.", 403)), R = (O.ItemNotFound, O.LimitExceeded, O.MethodNotAllowed, O.NotNullViolation, O.OutOfDate, O.RangeNotSatisfiable, O.RecordNotUnique, O.RouteNotFound, y(O.ServiceUnavailable, ({ service: e, reason: r }) => `Service "${e}" is unavailable. ${r}.`, 503)), w = (O.TokenExpired, O.UnexpectedResponse, O.UnprocessableContent, O.UnsupportedMediaType, O.UserSuspended, O.ValueOutOfRange, O.ValueTooLong, "email");
var A = function(e) {
	if (Array.isArray(e)) return m(e), {
		format: E,
		entries: e
	};
	m(e.entries), function({ prefix: e, vars: r }) {
		if (!g.test(e)) throw new Error(`Env prefix ${JSON.stringify(e)} must be upper case words, each ending in one "_", like "SUBSCRIPTIONS_" or "SUBSCRIPTIONS_STRIPE_"`);
		if (f.some((r) => r === e)) throw new Error(`Env prefix ${JSON.stringify(e)} is core's.`);
		for (const t of Object.keys(r)) {
			if (t.endsWith("_")) throw new Error(`Env variable ${JSON.stringify(t)} must not end with "_"`);
			if (!t.startsWith(e)) throw new Error(`Env variable ${JSON.stringify(t)} is not named under its prefix ${JSON.stringify(e)}`);
		}
	}(e.env);
	const r = {
		prefix: e.env.prefix,
		vars: e.env.vars
	};
	return {
		format: E,
		entries: e.entries.map((e) => ({
			...e,
			env: e.env ?? r
		}))
	};
}([function(e, r) {
	if ("function" != typeof r) throw new Error(`Auth protocol entry ${JSON.stringify(e)} gives ${JSON.stringify(typeof r)} instead of a factory`);
	return {
		type: "auth-protocol",
		name: e,
		config: r
	};
}("oauth2", function(n) {
	const i = (e, r) => e instanceof t.OPError ? "invalid_grant" === e.error ? (n.logger.warn(e, `[oauth2:${r}] Invalid grant`), new $()) : (n.logger.warn(e, `[oauth2:${r}] Unknown OP error`), new R({
		service: "oauth2",
		reason: `Service returned unexpected response: ${e.error_description}`
	})) : e instanceof t.RPError ? (n.logger.warn(e, `[oauth2:${r}] Unknown RP error`), new S()) : (n.logger.warn(e, `[oauth2:${r}] Unknown error`), e);
	class a extends n.auth.PasswordAuthProtocol {
		client;
		providerConfig;
		roleMap;
		constructor(e, t) {
			super(e, t);
			const { authorizeUrl: o, accessUrl: i, profileUrl: a, clientId: s, clientSecret: l, ...d } = t;
			if (!(o && i && a && s && l && d.provider)) throw n.logger.error(`[oauth2:${d.provider}] Invalid provider config`), new C({ provider: d.provider });
			this.providerConfig = d;
			const c = this.providerConfig.roleMapping;
			if (this.roleMap = c || {}, c instanceof Array) throw n.logger.error(`[oauth2:${d.provider}] Expected a JSON-Object as role mapping, got an Array instead. Make sure you declare the variable with 'json:' prefix.`), new T();
			const { Client: u } = new r({
				authorization_endpoint: o,
				token_endpoint: i,
				userinfo_endpoint: a,
				issuer: d.provider
			}), f = `AUTH_${t.provider.toUpperCase()}_CLIENT_`;
			this.client = new u({
				client_id: s,
				client_secret: l,
				redirect_uris: n.auth.FLOW_PURPOSES.map((e) => n.auth.toCallbackUrl(d.provider, e)),
				response_types: ["code"],
				...n.auth.getConfigFromEnv(f, {
					omitKey: [`${f}ID`, `${f}SECRET`],
					type: "underscore"
				})
			});
		}
		generateCodeVerifier() {
			return o.codeVerifier();
		}
		generateAuthUrl(e, r, t) {
			const { plainCodeChallenge: a } = this.providerConfig;
			try {
				const i = a ? e : o.codeChallenge(e);
				return this.client.authorizationUrl({
					scope: this.providerConfig.scope ?? w,
					access_type: "offline",
					prompt: r ? "consent" : void 0,
					..."object" == typeof this.providerConfig.params ? this.providerConfig.params : {},
					..."link" === t && { prompt: "login" },
					redirect_uri: n.auth.toCallbackUrl(this.providerConfig.provider, t),
					code_challenge: i,
					code_challenge_method: a ? "plain" : "S256",
					state: i
				});
			} catch (e) {
				throw i(e, this.providerConfig.provider);
			}
		}
		async getIdentity(r, t) {
			if (!r.code || !r.codeVerifier || !r.state) throw n.logger.warn(`[oauth2:${this.providerConfig.provider}] No code, codeVerifier or state in payload`), new S();
			const { plainCodeChallenge: a } = this.providerConfig;
			let s, l;
			try {
				s = await this.client.oauthCallback(n.auth.toCallbackUrl(this.providerConfig.provider, t.purpose), {
					code: r.code,
					state: r.state
				}, {
					code_verifier: r.codeVerifier,
					state: a ? r.codeVerifier : o.codeChallenge(r.codeVerifier)
				}), l = await this.client.userinfo(s.access_token);
			} catch (e) {
				throw i(e, this.providerConfig.provider);
			}
			let d = this.providerConfig.defaultRoleId;
			const c = this.providerConfig.groupClaimName ?? "groups", u = l[c];
			let f = [];
			if (u && (f = "string" == typeof u ? u.split(",") : [u].flat()), f.length > 0) {
				for (const e in this.roleMap) if (f.includes(e)) {
					d = this.roleMap[e];
					break;
				}
			} else Object.keys(this.roleMap).length > 0 && n.logger.debug(`[oauth2:${this.providerConfig.provider}] Configured group claim with name "${c}" does not exist or is empty.`);
			const p = e(l), { provider: h, emailKey: v, identifierKey: _, allowPublicRegistration: g, syncUserInfo: E } = this.providerConfig, m = this.providerConfig.emailVerifiedKey, I = p[v ?? "email"] ? String(p[v ?? "email"]) : void 0, y = p[_] ? String(p[_]) : I;
			if (!y) throw n.logger.warn(`[oauth2:${h}] Failed to find user identifier for provider "${h}"`), new S();
			const O = {
				provider: h,
				first_name: p[this.providerConfig.firstNameKey],
				last_name: p[this.providerConfig.lastNameKey],
				email: I,
				external_identifier: y,
				role: d,
				auth_data: s.refresh_token && JSON.stringify({ refreshToken: s.refresh_token })
			}, N = void 0 === m ? void 0 : p[m], C = void 0 !== I && n.auth.isEmailUnverified(this.providerConfig, N);
			if (C && !p[_]) throw n.logger.warn(`[oauth2:${h}] Unverified email can't be the identifier for provider ${JSON.stringify(h)}`), new S();
			const T = { auth_data: O.auth_data };
			return this.providerConfig.roleMapping && (T.role = d), E && (T.first_name = O.first_name, T.last_name = O.last_name, T.email = O.email), await n.auth.resolveSsoIdentity({
				knex: this.knex,
				schema: this.schema
			}, {
				logPrefix: `[oauth2:${h}]`,
				provider: h,
				identifier: y,
				email: I,
				emailUnverified: C,
				emailVerifiedClaim: N,
				userInfo: p,
				scope: s.scope ?? this.providerConfig.scope ?? w,
				updatePayload: T,
				createPayload: O,
				hookMeta: {
					identifier: y,
					provider: this.providerConfig.provider,
					providerPayload: {
						accessToken: s.access_token,
						idToken: s.id_token,
						userInfo: p
					}
				},
				allowPublicRegistration: g
			}, t);
		}
		async login(e) {
			return this.refresh(e);
		}
		async refresh(e) {
			let r = e.identity?.auth_data;
			if ("string" == typeof r) try {
				r = JSON.parse(r, (e, r) => "__proto__" === e ? void 0 : r);
			} catch {
				n.logger.warn(`[oauth2:${this.providerConfig.provider}] Session data isn't valid JSON: ${r}`);
			}
			if (r?.refreshToken) try {
				const t = await this.client.refresh(r.refreshToken);
				t.refresh_token && e.identity && await n.auth.updateIdentityAuthData({
					knex: this.knex,
					schema: this.schema
				}, e.identity.id, JSON.stringify({ refreshToken: t.refresh_token }));
			} catch (e) {
				throw i(e, this.providerConfig.provider);
			}
		}
	}
	return {
		protocolClass: a,
		createRouter: (e, r) => n.auth.createSsoAuthRouter(e, "oauth2", r)
	};
})]);
export { A as default };
