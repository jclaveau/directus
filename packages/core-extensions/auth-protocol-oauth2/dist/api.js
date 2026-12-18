import { flatten as e } from "flat";
import { Issuer as r, errors as t, generators as o } from "openid-client";
var i = Object.create, n = Object.defineProperty, a = Object.getOwnPropertyDescriptor, s = Object.getOwnPropertyNames, l = Object.getPrototypeOf, d = Object.prototype.hasOwnProperty, c = (e, r) => () => (r || (e((r = { exports: {} }).exports, r), e = null), r.exports), u = (e, r, t) => (t = null != e ? i(l(e)) : {}, ((e, r, t, o) => {
	if (r && "object" == typeof r || "function" == typeof r) for (var i, l = s(r), c = 0, u = l.length; c < u; c++) i = l[c], d.call(e, i) || i === t || n(e, i, {
		get: ((e) => r[e]).bind(null, i),
		enumerable: !(o = a(r, i)) || o.enumerable
	});
	return e;
})(!r && e && e.__esModule && d.call(e, "default") ? t : n(t, "default", {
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
	var t = 1e3, o = 60 * t, i = 60 * o, n = 24 * i, a = 7 * n, s = 365.25 * n;
	function l(e, r, t, o) {
		var i = r >= 1.5 * t;
		return Math.round(e / t) + " " + o + (i ? "s" : "");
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
				case "d": return l * n;
				case "hours":
				case "hour":
				case "hrs":
				case "hr":
				case "h": return l * i;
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
		if ("number" === u && isFinite(e)) return r.long ? (d = e, (c = Math.abs(d)) >= n ? l(d, c, n, "day") : c >= i ? l(d, c, i, "hour") : c >= o ? l(d, c, o, "minute") : c >= t ? l(d, c, t, "second") : d + " ms") : function(e) {
			var r = Math.abs(e);
			return r >= n ? Math.round(e / n) + "d" : r >= i ? Math.round(e / i) + "h" : r >= o ? Math.round(e / o) + "m" : r >= t ? Math.round(e / t) + "s" : e + "ms";
		}(e);
		throw new Error("val is not a non-empty string or a valid number. val=" + JSON.stringify(e));
	};
})(), 1);
const O = (e, r, t = 500) => class extends Error {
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
let y = function(e) {
	return e.AccountLoginRequired = "ACCOUNT_LOGIN_REQUIRED", e.AddressNotProvided = "ADDRESS_NOT_PROVIDED", e.AddressNotVouched = "ADDRESS_NOT_VOUCHED", e.AddressOnOtherAccount = "ADDRESS_ON_OTHER_ACCOUNT", e.ContainsNullValues = "CONTAINS_NULL_VALUES", e.ContentTooLarge = "CONTENT_TOO_LARGE", e.DatabasePoolExhausted = "DATABASE_POOL_EXHAUSTED", e.Forbidden = "FORBIDDEN", e.IllegalAssetTransformation = "ILLEGAL_ASSET_TRANSFORMATION", e.Internal = "INTERNAL_SERVER_ERROR", e.InvalidCredentials = "INVALID_CREDENTIALS", e.InvalidForeignKey = "INVALID_FOREIGN_KEY", e.InvalidIp = "INVALID_IP", e.InvalidOtp = "INVALID_OTP", e.InvalidPayload = "INVALID_PAYLOAD", e.InvalidProvider = "INVALID_PROVIDER", e.InvalidAuthProviderConfig = "INVALID_AUTH_PROVIDER_CONFIG", e.InvalidQuery = "INVALID_QUERY", e.InvalidToken = "INVALID_TOKEN", e.ItemNotFound = "ITEM_NOT_FOUND", e.LimitExceeded = "LIMIT_EXCEEDED", e.MethodNotAllowed = "METHOD_NOT_ALLOWED", e.NotNullViolation = "NOT_NULL_VIOLATION", e.OutOfDate = "OUT_OF_DATE", e.RangeNotSatisfiable = "RANGE_NOT_SATISFIABLE", e.ReauthenticationRequired = "REAUTHENTICATION_REQUIRED", e.RecordNotUnique = "RECORD_NOT_UNIQUE", e.RequestsExceeded = "REQUESTS_EXCEEDED", e.RouteNotFound = "ROUTE_NOT_FOUND", e.ServiceUnavailable = "SERVICE_UNAVAILABLE", e.TokenExpired = "TOKEN_EXPIRED", e.UnexpectedResponse = "UNEXPECTED_RESPONSE", e.UnprocessableContent = "UNPROCESSABLE_CONTENT", e.UnsupportedMediaType = "UNSUPPORTED_MEDIA_TYPE", e.UserSuspended = "USER_SUSPENDED", e.ValueOutOfRange = "VALUE_OUT_OF_RANGE", e.ValueTooLong = "VALUE_TOO_LONG", e;
}({});
y.ContainsNullValues, y.ContentTooLarge;
const C = (y.DatabasePoolExhausted, y.Forbidden, y.RequestsExceeded, y.IllegalAssetTransformation, y.Internal, O(y.InvalidCredentials, "Invalid user credentials.", 401)), S = (y.InvalidForeignKey, y.InvalidIp, y.InvalidOtp, y.InvalidPayload, O(y.InvalidAuthProviderConfig, "Invalid config.", 503)), T = O(y.InvalidProvider, "Invalid provider.", 403), R = (y.InvalidQuery, O(y.InvalidToken, "Invalid token.", 403)), A = (y.ItemNotFound, y.LimitExceeded, y.MethodNotAllowed, y.NotNullViolation, y.OutOfDate, y.RangeNotSatisfiable, y.ReauthenticationRequired, y.RecordNotUnique, y.RouteNotFound, O(y.ServiceUnavailable, ({ service: e, reason: r }) => `Service "${e}" is unavailable. ${r}.`, 503)), $ = (y.TokenExpired, y.UnexpectedResponse, y.UnprocessableContent, y.UnsupportedMediaType, y.UserSuspended, y.ValueOutOfRange, y.ValueTooLong, "email");
var w = function(e) {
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
}("oauth2", function(i) {
	const n = (e, r) => e instanceof t.OPError ? "invalid_grant" === e.error ? (i.logger.warn(e, `[oauth2:${r}] Invalid grant`), new R()) : (i.logger.warn(e, `[oauth2:${r}] Unknown OP error`), new A({
		service: "oauth2",
		reason: `Service returned unexpected response: ${e.error_description}`
	})) : e instanceof t.RPError ? (i.logger.warn(e, `[oauth2:${r}] Unknown RP error`), new C()) : (i.logger.warn(e, `[oauth2:${r}] Unknown error`), e);
	class a extends i.auth.PasswordAuthProtocol {
		client;
		providerConfig;
		roleMap;
		constructor(e, t) {
			super(e, t);
			const { authorizeUrl: o, accessUrl: n, profileUrl: a, clientId: s, clientSecret: l, ...d } = t;
			if (!(o && n && a && s && l && d.provider)) throw i.logger.error(`[oauth2:${d.provider}] Invalid provider config`), new S({ provider: d.provider });
			this.providerConfig = d;
			const c = this.providerConfig.roleMapping;
			if (this.roleMap = c || {}, c instanceof Array) throw i.logger.error(`[oauth2:${d.provider}] Expected a JSON-Object as role mapping, got an Array instead. Make sure you declare the variable with 'json:' prefix.`), new T();
			const { Client: u } = new r({
				authorization_endpoint: o,
				token_endpoint: n,
				userinfo_endpoint: a,
				issuer: d.provider
			}), f = `AUTH_${t.provider.toUpperCase()}_CLIENT_`;
			this.client = new u({
				client_id: s,
				client_secret: l,
				redirect_uris: i.auth.FLOW_PURPOSES.map((e) => i.auth.toCallbackUrl(d.provider, e)),
				response_types: ["code"],
				...i.auth.getConfigFromEnv(f, {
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
				const n = a ? e : o.codeChallenge(e);
				return this.client.authorizationUrl({
					scope: this.providerConfig.scope ?? $,
					access_type: "offline",
					prompt: r ? "consent" : void 0,
					..."object" == typeof this.providerConfig.params ? this.providerConfig.params : {},
					...("link" === t || "reauthenticate" === t) && { prompt: "login" },
					redirect_uri: i.auth.toCallbackUrl(this.providerConfig.provider, t),
					code_challenge: n,
					code_challenge_method: a ? "plain" : "S256",
					state: n
				});
			} catch (e) {
				throw n(e, this.providerConfig.provider);
			}
		}
		async getIdentity(r, t) {
			if (!r.code || !r.codeVerifier || !r.state) throw i.logger.warn(`[oauth2:${this.providerConfig.provider}] No code, codeVerifier or state in payload`), new C();
			const { plainCodeChallenge: a } = this.providerConfig;
			let s, l;
			try {
				s = await this.client.oauthCallback(i.auth.toCallbackUrl(this.providerConfig.provider, t.purpose), {
					code: r.code,
					state: r.state
				}, {
					code_verifier: r.codeVerifier,
					state: a ? r.codeVerifier : o.codeChallenge(r.codeVerifier)
				}), l = await this.client.userinfo(s.access_token);
			} catch (e) {
				throw n(e, this.providerConfig.provider);
			}
			const { emailsUrl: d } = this.providerConfig, c = void 0 === d ? null : await this.fetchPrimaryAddress(d, s.access_token);
			let u = this.providerConfig.defaultRoleId;
			const f = this.providerConfig.groupClaimName ?? "groups", p = l[f];
			let h = [];
			if (p && (h = "string" == typeof p ? p.split(",") : [p].flat()), h.length > 0) {
				for (const e in this.roleMap) if (h.includes(e)) {
					u = this.roleMap[e];
					break;
				}
			} else Object.keys(this.roleMap).length > 0 && i.logger.debug(`[oauth2:${this.providerConfig.provider}] Configured group claim with name "${f}" does not exist or is empty.`);
			const v = e(l), { provider: _, emailKey: g, identifierKey: E, allowPublicRegistration: m, syncUserInfo: I } = this.providerConfig, O = this.providerConfig.emailVerifiedKey, y = v[g ?? "email"] ? String(v[g ?? "email"]) : void 0, N = void 0 === d ? y : c?.email, S = v[E] ? String(v[E]) : N;
			if (!S) throw i.logger.warn(`[oauth2:${_}] Failed to find user identifier for provider "${_}"`), new C();
			const T = {
				provider: _,
				first_name: v[this.providerConfig.firstNameKey],
				last_name: v[this.providerConfig.lastNameKey],
				email: N,
				external_identifier: S,
				role: u,
				auth_data: s.refresh_token && JSON.stringify({ refreshToken: s.refresh_token })
			}, R = void 0 === O ? void 0 : v[O], A = void 0 === d ? R : c?.verified, w = { auth_data: T.auth_data };
			return this.providerConfig.roleMapping && (w.role = u), I && (w.first_name = T.first_name, w.last_name = T.last_name, w.email = T.email), await i.auth.resolveSsoIdentity({
				knex: this.knex,
				schema: this.schema
			}, {
				logPrefix: `[oauth2:${_}]`,
				provider: _,
				identifier: S,
				email: N,
				requireVerifiedEmail: !1 !== this.providerConfig.requireVerifiedEmail,
				emailVerifiedClaim: A,
				userInfo: v,
				scope: s.scope ?? this.providerConfig.scope ?? $,
				updatePayload: w,
				createPayload: T,
				hookMeta: {
					identifier: S,
					provider: this.providerConfig.provider,
					providerPayload: {
						accessToken: s.access_token,
						idToken: s.id_token,
						userInfo: v
					}
				},
				allowPublicRegistration: m
			}, t);
		}
		async fetchPrimaryAddress(e, r) {
			const t = this.providerConfig.provider;
			let o;
			try {
				o = await this.client.requestResource(e, r, { headers: { Accept: "application/json" } });
			} catch (e) {
				throw n(e, t);
			}
			const { statusCode: a = 0, body: s } = o;
			if ([
				401,
				403,
				404
			].includes(a)) return i.logger.warn(`[oauth2:${t}] ${JSON.stringify(e)} refused the addresses with a ${a}`), null;
			if (200 !== a) throw new A({
				service: "oauth2",
				reason: `${JSON.stringify(e)} answered ${a}`
			});
			return JSON.parse(String(s)).find(({ email: e, primary: r }) => r && !e.toLowerCase().endsWith("@users.noreply.github.com")) ?? null;
		}
		async login(e) {
			return this.refresh(e);
		}
		async refresh(e) {
			let r = e.identity?.auth_data;
			if ("string" == typeof r) try {
				r = JSON.parse(r, (e, r) => "__proto__" === e ? void 0 : r);
			} catch {
				i.logger.warn(`[oauth2:${this.providerConfig.provider}] Session data isn't valid JSON: ${r}`);
			}
			if (r?.refreshToken) try {
				const t = await this.client.refresh(r.refreshToken);
				t.refresh_token && e.identity && await i.auth.updateIdentityAuthData({
					knex: this.knex,
					schema: this.schema
				}, e.identity.id, JSON.stringify({ refreshToken: t.refresh_token }));
			} catch (e) {
				throw n(e, this.providerConfig.provider);
			}
		}
	}
	return {
		protocolClass: a,
		createRouter: (e, r) => i.auth.createSsoAuthRouter(e, "oauth2", r)
	};
})]);
export { w as default };
