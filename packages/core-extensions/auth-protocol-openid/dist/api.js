import { Issuer as e, custom as t, errors as n, generators as o } from "openid-client";
import { flatten as r } from "flat";
var i = Object.create, a = Object.defineProperty, s = Object.getOwnPropertyDescriptor, c = Object.getOwnPropertyNames, l = Object.getPrototypeOf, d = Object.prototype.hasOwnProperty, u = (e, t) => () => (t || (e((t = { exports: {} }).exports, t), e = null), t.exports), f = (e, t, n) => (n = null != e ? i(l(e)) : {}, ((e, t, n, o) => {
	if (t && "object" == typeof t || "function" == typeof t) for (var r, i = c(t), l = 0, u = i.length; l < u; l++) r = i[l], d.call(e, r) || r === n || a(e, r, {
		get: ((e) => t[e]).bind(null, r),
		enumerable: !(o = s(t, r)) || o.enumerable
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
], v = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_$/;
const g = "scalabus/1";
function I(e) {
	const t = /* @__PURE__ */ new Set();
	for (const { name: n } of e) {
		if (t.has(n)) throw new Error(`Bundle entries repeat the name ${JSON.stringify(n)}`);
		t.add(n);
	}
}
f(u((e, t) => {
	var n = 1e3, o = 60 * n, r = 60 * o, i = 24 * r, a = 7 * i, s = 365.25 * i;
	function c(e, t, n, o) {
		var r = t >= 1.5 * n;
		return Math.round(e / n) + " " + o + (r ? "s" : "");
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
				case "d": return c * i;
				case "hours":
				case "hour":
				case "hrs":
				case "hr":
				case "h": return c * r;
				case "minutes":
				case "minute":
				case "mins":
				case "min":
				case "m": return c * o;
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
		if ("number" === u && isFinite(e)) return t.long ? (l = e, (d = Math.abs(l)) >= i ? c(l, d, i, "day") : d >= r ? c(l, d, r, "hour") : d >= o ? c(l, d, o, "minute") : d >= n ? c(l, d, n, "second") : l + " ms") : function(e) {
			var t = Math.abs(e);
			return t >= i ? Math.round(e / i) + "d" : t >= r ? Math.round(e / r) + "h" : t >= o ? Math.round(e / o) + "m" : t >= n ? Math.round(e / n) + "s" : e + "ms";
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
let N = function(e) {
	return e.AccountLoginRequired = "ACCOUNT_LOGIN_REQUIRED", e.AddressNotProvided = "ADDRESS_NOT_PROVIDED", e.AddressNotVouched = "ADDRESS_NOT_VOUCHED", e.AddressOnOtherAccount = "ADDRESS_ON_OTHER_ACCOUNT", e.ContainsNullValues = "CONTAINS_NULL_VALUES", e.ContentTooLarge = "CONTENT_TOO_LARGE", e.DatabasePoolExhausted = "DATABASE_POOL_EXHAUSTED", e.Forbidden = "FORBIDDEN", e.IllegalAssetTransformation = "ILLEGAL_ASSET_TRANSFORMATION", e.Internal = "INTERNAL_SERVER_ERROR", e.InvalidCredentials = "INVALID_CREDENTIALS", e.InvalidForeignKey = "INVALID_FOREIGN_KEY", e.InvalidIp = "INVALID_IP", e.InvalidOtp = "INVALID_OTP", e.InvalidPayload = "INVALID_PAYLOAD", e.InvalidProvider = "INVALID_PROVIDER", e.InvalidAuthProviderConfig = "INVALID_AUTH_PROVIDER_CONFIG", e.InvalidQuery = "INVALID_QUERY", e.InvalidToken = "INVALID_TOKEN", e.ItemNotFound = "ITEM_NOT_FOUND", e.LimitExceeded = "LIMIT_EXCEEDED", e.MethodNotAllowed = "METHOD_NOT_ALLOWED", e.NotNullViolation = "NOT_NULL_VIOLATION", e.OutOfDate = "OUT_OF_DATE", e.ProofOfOtherBrowser = "PROOF_OF_OTHER_BROWSER", e.RangeNotSatisfiable = "RANGE_NOT_SATISFIABLE", e.ReauthenticationRequired = "REAUTHENTICATION_REQUIRED", e.RecordNotUnique = "RECORD_NOT_UNIQUE", e.RequestsExceeded = "REQUESTS_EXCEEDED", e.RouteNotFound = "ROUTE_NOT_FOUND", e.ServiceUnavailable = "SERVICE_UNAVAILABLE", e.TokenExpired = "TOKEN_EXPIRED", e.UnexpectedResponse = "UNEXPECTED_RESPONSE", e.UnprocessableContent = "UNPROCESSABLE_CONTENT", e.UnsupportedMediaType = "UNSUPPORTED_MEDIA_TYPE", e.UserSuspended = "USER_SUSPENDED", e.ValueOutOfRange = "VALUE_OUT_OF_RANGE", e.ValueTooLong = "VALUE_TOO_LONG", e;
}({});
N.ContainsNullValues, N.ContentTooLarge;
const S = (N.DatabasePoolExhausted, N.Forbidden, N.RequestsExceeded, N.IllegalAssetTransformation, N.Internal, y(N.InvalidCredentials, "Invalid user credentials.", 401)), R = (N.InvalidForeignKey, N.InvalidIp, N.InvalidOtp, N.InvalidPayload, y(N.InvalidAuthProviderConfig, "Invalid config.", 503)), $ = y(N.InvalidProvider, "Invalid provider.", 403), C = (N.InvalidQuery, y(N.InvalidToken, "Invalid token.", 403)), A = (N.ItemNotFound, N.LimitExceeded, N.MethodNotAllowed, N.NotNullViolation, N.OutOfDate, N.RangeNotSatisfiable, N.ReauthenticationRequired, N.RecordNotUnique, N.RouteNotFound, y(N.ServiceUnavailable, ({ service: e, reason: t }) => `Service "${e}" is unavailable. ${t}.`, 503));
N.TokenExpired, N.UnexpectedResponse, N.UnprocessableContent, N.UnsupportedMediaType, N.UserSuspended, N.ValueOutOfRange, N.ValueTooLong;
function w(e, t, o, r) {
	const i = `[${t}:${o}]`;
	return e instanceof n.OPError ? "invalid_grant" === e.error ? (r.warn(e, `${i} Invalid grant`), new C()) : (r.warn(e, `${i} Unknown OP error`), new A({
		service: t,
		reason: `Service returned unexpected response: ${e.error_description}`
	})) : e instanceof n.RPError ? (r.warn(e, `${i} Unknown RP error`), new S()) : (r.warn(e, `${i} Unknown error`), e);
}
async function U(e, { context: t, dbOptions: n, protocolName: o, providerName: r, readClient: i }) {
	const { auth: a, logger: s } = t, c = function(e, t, n) {
		const o = e.identity?.auth_data;
		if ("string" != typeof o) return o?.refreshToken;
		try {
			return JSON.parse(o, (e, t) => "__proto__" === e ? void 0 : t)?.refreshToken;
		} catch {
			n.warn(`${t} Session data of identity ${JSON.stringify(e.identity?.id)} isn't valid JSON`);
			return;
		}
	}(e, `[${o}:${r}]`, s);
	if (c) try {
		const t = await (await i()).refresh(c);
		t.refresh_token && e.identity && await a.updateIdentityAuthData(n, e.identity.id, JSON.stringify({ refreshToken: t.refresh_token }));
	} catch (e) {
		throw w(e, o, r, s);
	}
}
function P(e, t) {
	return {
		auth_data: e.auth_data,
		...t.roleMapping && { role: e.role },
		...t.syncUserInfo && {
			first_name: e.first_name,
			last_name: e.last_name,
			email: e.email
		}
	};
}
function D(e, t) {
	return {
		...!1 !== e && { prompt: {
			true: "consent",
			none: "none"
		}[`${e}`] },
		...void 0 !== t && { login_hint: t }
	};
}
const b = "openid profile email", L = /* @__PURE__ */ new Set([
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
var x = function(e) {
	if (Array.isArray(e)) return I(e), {
		format: g,
		entries: e
	};
	I(e.entries), function({ prefix: e, vars: t }) {
		if (!v.test(e)) throw new Error(`Env prefix ${JSON.stringify(e)} must be upper case words, each ending in one "_", like "SUBSCRIPTIONS_" or "SUBSCRIPTIONS_STRIPE_"`);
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
		format: g,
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
}("openid", function(n) {
	const { auth: i, logger: a } = n;
	class s extends i.PasswordAuthProtocol {
		client;
		config;
		roleMap;
		constructor(e, t) {
			super(e, t);
			const { issuerUrl: n, clientId: o, clientSecret: r, clientPrivateKeys: i, clientTokenEndpointAuthMethod: s, provider: c, issuerDiscoveryMustSucceed: l } = t;
			if (!(n && o && (r || "private_key_jwt" === s && i) && c)) throw a.error(`[openid:${c}] Invalid provider config`), new R({ provider: c });
			this.config = t, this.roleMap = function(e, t, n) {
				const { provider: o, roleMapping: r } = e;
				if (r instanceof Array) throw n.error(`[${t}:${o}] Expected a JSON-Object as role mapping, got an Array instead. Make sure you declare the variable with 'json:' prefix.`), new $();
				return r || {};
			}(t, "openid", a), this.client = null, this.getClient().catch((e) => {
				a.error(e, `[openid:${c}] Failed to fetch provider config`), !1 !== l && (a.error(`[openid:${c}] AUTH_${c.toUpperCase()}_ISSUER_DISCOVERY_MUST_SUCCEED is enabled and discovery failed, exiting`), process.exit(1));
			});
		}
		async getClient() {
			if (this.client) return this.client;
			const { issuerUrl: n, clientId: o, clientSecret: r, clientPrivateKeys: s, clientTokenEndpointAuthMethod: c, provider: l } = this.config, d = "private_key_jwt" === c, u = `AUTH_${l.toUpperCase()}`, f = i.getConfigFromEnv(`${u}_CLIENT_HTTP_`);
			f && (e[t.http_options] = (e, t) => ({
				...t,
				...f
			}));
			const p = await e.discover(n);
			if (!p.metadata.response_types_supported?.includes("code")) throw a.error(`[openid:${l}] OpenID provider does not support required code flow`), new R({ provider: l });
			const _ = new p.Client({
				client_id: o,
				...!d && { client_secret: r },
				redirect_uris: i.FLOW_PURPOSES.map((e) => i.toCallbackUrl(this.config.provider, e)),
				response_types: ["code"],
				...i.getConfigFromEnv(`${u}_CLIENT_`, {
					omitKey: [
						`${u}_CLIENT_ID`,
						`${u}_CLIENT_SECRET`,
						`${u}_CLIENT_PRIVATE_KEYS`
					],
					omitPrefix: [`${u}_CLIENT_HTTP_`],
					type: "underscore"
				})
			}, d ? { keys: s } : void 0);
			return f && (_[t.http_options] = (e, t) => ({
				...t,
				...f
			})), this.client = _, _;
		}
		generateCodeVerifier() {
			return o.codeVerifier();
		}
		async generateAuthUrl(e, t = !1, n = "login", r) {
			const { plainCodeChallenge: s } = this.config;
			try {
				const a = await this.getClient(), c = s ? e : o.codeChallenge(e);
				return a.authorizationUrl({
					scope: this.config.scope ?? b,
					access_type: "offline",
					..."object" == typeof this.config.params ? this.config.params : {},
					...D(t, r),
					..."link" === n && { prompt: "login" },
					..."reauthenticate" === n && {
						prompt: "login",
						max_age: 0
					},
					redirect_uri: i.toCallbackUrl(this.config.provider, n),
					code_challenge: c,
					code_challenge_method: s ? "plain" : "S256",
					state: c,
					nonce: c
				});
			} catch (e) {
				throw w(e, "openid", this.config.provider, a);
			}
		}
		async getIdentity(e, t) {
			if (!e.code || !e.codeVerifier || !e.state) throw a.warn(`[openid:${this.config.provider}] No code, codeVerifier or state in payload`), new S();
			const { plainCodeChallenge: n } = this.config;
			let s, c, l;
			try {
				const r = await this.getClient(), a = n ? e.codeVerifier : o.codeChallenge(e.codeVerifier);
				s = await r.callback(i.toCallbackUrl(this.config.provider, t.purpose), {
					code: e.code,
					state: e.state,
					iss: e.iss
				}, {
					code_verifier: e.codeVerifier,
					state: a,
					nonce: a
				}), c = s.claims(), l = c, r.issuer.metadata.userinfo_endpoint && (l = function(e, t) {
					const { email_verified: n, ...o } = e;
					return {
						...o,
						...!(void 0 !== t.email && String(t.email).toLowerCase() !== String(e.email).toLowerCase()) && void 0 !== n && { email_verified: n },
						...t
					};
				}(c, await r.userinfo(s, { tokenType: "Bearer" })));
			} catch (e) {
				throw w(e, "openid", this.config.provider, a);
			}
			const d = function(e, t, n, o, r) {
				const i = t.groupClaimName ?? "groups", a = (s = e[i]) ? "string" == typeof s ? s.split(",") : [s].flat() : [];
				var s;
				const c = Object.keys(n);
				0 === a.length && c.length > 0 && r.debug(`[${o}:${t.provider}] Configured group claim with name "${i}" does not exist or is empty.`);
				const l = c.find((e) => a.includes(e));
				return void 0 === l ? t.defaultRoleId : n[l];
			}(l, this.config, this.roleMap, "openid", a), u = r(l), { provider: f, identifierKey: p, allowPublicRegistration: _ } = this.config, h = u.email ? String(u.email) : void 0, E = u[p ?? "sub"], m = E ? String(E) : h;
			if (!m) throw a.warn(`[openid:${f}] Failed to find user identifier for provider "${f}"`), new S();
			const v = {
				provider: f,
				first_name: u.given_name,
				last_name: u.family_name,
				email: h,
				external_identifier: m,
				role: d,
				auth_data: s.refresh_token && JSON.stringify({ refreshToken: s.refresh_token })
			};
			return await i.resolveSsoIdentity({
				knex: this.knex,
				schema: this.schema
			}, {
				logPrefix: `[openid:${f}]`,
				provider: f,
				identifier: m,
				email: h,
				requireVerifiedEmail: !1 !== this.config.requireVerifiedEmail,
				emailVerifiedClaim: u.email_verified,
				..."number" == typeof c.auth_time && { authTime: c.auth_time },
				userInfo: r(Object.fromEntries(Object.entries(l).filter(([e]) => !L.has(e)))),
				scope: s.scope ?? this.config.scope ?? b,
				updatePayload: P(v, this.config),
				createPayload: v,
				hookMeta: {
					identifier: m,
					provider: this.config.provider,
					providerPayload: {
						accessToken: s.access_token,
						idToken: s.id_token,
						userInfo: u
					}
				},
				allowPublicRegistration: _
			}, t);
		}
		async login(e) {
			return this.refresh(e);
		}
		async refresh(e) {
			await U(e, {
				context: n,
				dbOptions: {
					knex: this.knex,
					schema: this.schema
				},
				protocolName: "openid",
				providerName: this.config.provider,
				readClient: () => this.getClient()
			});
		}
	}
	return {
		protocolClass: s,
		createRouter: (e, t) => i.createSsoAuthRouter(e, "openid", t)
	};
})]);
export { x as default };
