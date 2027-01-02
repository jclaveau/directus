import { Issuer as e, errors as r, generators as t } from "openid-client";
import { flatten as o } from "flat";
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
let I = function(e) {
	return e.AccountLoginRequired = "ACCOUNT_LOGIN_REQUIRED", e.AddressNotProvided = "ADDRESS_NOT_PROVIDED", e.AddressNotVouched = "ADDRESS_NOT_VOUCHED", e.AddressOnOtherAccount = "ADDRESS_ON_OTHER_ACCOUNT", e.ContainsNullValues = "CONTAINS_NULL_VALUES", e.ContentTooLarge = "CONTENT_TOO_LARGE", e.DatabasePoolExhausted = "DATABASE_POOL_EXHAUSTED", e.Forbidden = "FORBIDDEN", e.IllegalAssetTransformation = "ILLEGAL_ASSET_TRANSFORMATION", e.Internal = "INTERNAL_SERVER_ERROR", e.InvalidCredentials = "INVALID_CREDENTIALS", e.InvalidForeignKey = "INVALID_FOREIGN_KEY", e.InvalidIp = "INVALID_IP", e.InvalidOtp = "INVALID_OTP", e.InvalidPayload = "INVALID_PAYLOAD", e.InvalidProvider = "INVALID_PROVIDER", e.InvalidAuthProviderConfig = "INVALID_AUTH_PROVIDER_CONFIG", e.InvalidQuery = "INVALID_QUERY", e.InvalidToken = "INVALID_TOKEN", e.ItemNotFound = "ITEM_NOT_FOUND", e.LimitExceeded = "LIMIT_EXCEEDED", e.MethodNotAllowed = "METHOD_NOT_ALLOWED", e.NotNullViolation = "NOT_NULL_VIOLATION", e.OutOfDate = "OUT_OF_DATE", e.ProofOfOtherBrowser = "PROOF_OF_OTHER_BROWSER", e.RangeNotSatisfiable = "RANGE_NOT_SATISFIABLE", e.ReauthenticationRequired = "REAUTHENTICATION_REQUIRED", e.RecordNotUnique = "RECORD_NOT_UNIQUE", e.RequestsExceeded = "REQUESTS_EXCEEDED", e.RouteNotFound = "ROUTE_NOT_FOUND", e.ServiceUnavailable = "SERVICE_UNAVAILABLE", e.TokenExpired = "TOKEN_EXPIRED", e.UnexpectedResponse = "UNEXPECTED_RESPONSE", e.UnprocessableContent = "UNPROCESSABLE_CONTENT", e.UnsupportedMediaType = "UNSUPPORTED_MEDIA_TYPE", e.UserSuspended = "USER_SUSPENDED", e.ValueOutOfRange = "VALUE_OUT_OF_RANGE", e.ValueTooLong = "VALUE_TOO_LONG", e;
}({});
I.ContainsNullValues, I.ContentTooLarge;
const S = (I.DatabasePoolExhausted, I.Forbidden, I.RequestsExceeded, I.IllegalAssetTransformation, I.Internal, y(I.InvalidCredentials, "Invalid user credentials.", 401)), C = (I.InvalidForeignKey, I.InvalidIp, I.InvalidOtp, I.InvalidPayload, y(I.InvalidAuthProviderConfig, "Invalid config.", 503)), R = y(I.InvalidProvider, "Invalid provider.", 403), T = (I.InvalidQuery, y(I.InvalidToken, "Invalid token.", 403)), $ = (I.ItemNotFound, I.LimitExceeded, I.MethodNotAllowed, I.NotNullViolation, I.OutOfDate, I.RangeNotSatisfiable, I.ReauthenticationRequired, I.RecordNotUnique, I.RouteNotFound, y(I.ServiceUnavailable, ({ service: e, reason: r }) => `Service "${e}" is unavailable. ${r}.`, 503));
I.TokenExpired, I.UnexpectedResponse, I.UnprocessableContent, I.UnsupportedMediaType, I.UserSuspended, I.ValueOutOfRange, I.ValueTooLong;
function A(e, t, o, n) {
	const i = `[${t}:${o}]`;
	return e instanceof r.OPError ? "invalid_grant" === e.error ? (n.warn(e, `${i} Invalid grant`), new T()) : (n.warn(e, `${i} Unknown OP error`), new $({
		service: t,
		reason: `Service returned unexpected response: ${e.error_description}`
	})) : e instanceof r.RPError ? (n.warn(e, `${i} Unknown RP error`), new S()) : (n.warn(e, `${i} Unknown error`), e);
}
async function w(e, { context: r, dbOptions: t, protocolName: o, providerName: n, readClient: i }) {
	const { auth: a, logger: s } = r, l = function(e, r, t) {
		const o = e.identity?.auth_data;
		if ("string" != typeof o) return o?.refreshToken;
		try {
			return JSON.parse(o, (e, r) => "__proto__" === e ? void 0 : r)?.refreshToken;
		} catch {
			t.warn(`${r} Session data of identity ${JSON.stringify(e.identity?.id)} isn't valid JSON`);
			return;
		}
	}(e, `[${o}:${n}]`, s);
	if (l) try {
		const r = await (await i()).refresh(l);
		r.refresh_token && e.identity && await a.updateIdentityAuthData(t, e.identity.id, JSON.stringify({ refreshToken: r.refresh_token }));
	} catch (e) {
		throw A(e, o, n, s);
	}
}
function U(e, r) {
	return {
		auth_data: e.auth_data,
		...r.roleMapping && { role: e.role },
		...r.syncUserInfo && {
			first_name: e.first_name,
			last_name: e.last_name,
			email: e.email
		}
	};
}
function P(e, r) {
	return {
		...!1 !== e && { prompt: {
			true: "consent",
			none: "none"
		}[`${e}`] },
		...void 0 !== r && { login_hint: r }
	};
}
const D = "email";
var b = function(e) {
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
}("oauth2", function(r) {
	class n extends r.auth.PasswordAuthProtocol {
		client;
		providerConfig;
		roleMap;
		constructor(t, o) {
			super(t, o);
			const { authorizeUrl: n, accessUrl: i, profileUrl: a, clientId: s, clientSecret: l, ...d } = o;
			if (!(n && i && a && s && l && d.provider)) throw r.logger.error(`[oauth2:${d.provider}] Invalid provider config`), new C({ provider: d.provider });
			this.providerConfig = d, this.roleMap = function(e, r, t) {
				const { provider: o, roleMapping: n } = e;
				if (n instanceof Array) throw t.error(`[${r}:${o}] Expected a JSON-Object as role mapping, got an Array instead. Make sure you declare the variable with 'json:' prefix.`), new R();
				return n || {};
			}(this.providerConfig, "oauth2", r.logger);
			const { Client: c } = new e({
				authorization_endpoint: n,
				token_endpoint: i,
				userinfo_endpoint: a,
				issuer: d.provider
			}), u = `AUTH_${o.provider.toUpperCase()}_CLIENT_`;
			this.client = new c({
				client_id: s,
				client_secret: l,
				redirect_uris: r.auth.FLOW_PURPOSES.map((e) => r.auth.toCallbackUrl(d.provider, e)),
				response_types: ["code"],
				...r.auth.getConfigFromEnv(u, {
					omitKey: [`${u}ID`, `${u}SECRET`],
					type: "underscore"
				})
			});
		}
		generateCodeVerifier() {
			return t.codeVerifier();
		}
		generateAuthUrl(e, o, n, i) {
			const { plainCodeChallenge: a } = this.providerConfig;
			try {
				const s = a ? e : t.codeChallenge(e);
				return this.client.authorizationUrl({
					scope: this.providerConfig.scope ?? D,
					access_type: "offline",
					..."object" == typeof this.providerConfig.params ? this.providerConfig.params : {},
					...P(o, i),
					...("link" === n || "reauthenticate" === n) && { prompt: "login" },
					redirect_uri: r.auth.toCallbackUrl(this.providerConfig.provider, n),
					code_challenge: s,
					code_challenge_method: a ? "plain" : "S256",
					state: s
				});
			} catch (e) {
				throw A(e, "oauth2", this.providerConfig.provider, r.logger);
			}
		}
		async getIdentity(e, n) {
			if (!e.code || !e.codeVerifier || !e.state) throw r.logger.warn(`[oauth2:${this.providerConfig.provider}] No code, codeVerifier or state in payload`), new S();
			const { plainCodeChallenge: i } = this.providerConfig;
			let a, s;
			try {
				a = await this.client.oauthCallback(r.auth.toCallbackUrl(this.providerConfig.provider, n.purpose), {
					code: e.code,
					state: e.state
				}, {
					code_verifier: e.codeVerifier,
					state: i ? e.codeVerifier : t.codeChallenge(e.codeVerifier)
				}), s = await this.client.userinfo(a.access_token);
			} catch (e) {
				throw A(e, "oauth2", this.providerConfig.provider, r.logger);
			}
			const { emailsUrl: l } = this.providerConfig, d = l ? await this.fetchPrimaryAddress(l, a.access_token) : null, c = function(e, r, t, o, n) {
				const i = r.groupClaimName ?? "groups", a = (s = e[i]) ? "string" == typeof s ? s.split(",") : [s].flat() : [];
				var s;
				const l = Object.keys(t);
				0 === a.length && l.length > 0 && n.debug(`[${o}:${r.provider}] Configured group claim with name "${i}" does not exist or is empty.`);
				const d = l.find((e) => a.includes(e));
				return void 0 === d ? r.defaultRoleId : t[d];
			}(s, this.providerConfig, this.roleMap, "oauth2", r.logger), u = o(s), { provider: f, emailKey: p, identifierKey: h, allowPublicRegistration: _ } = this.providerConfig, v = this.providerConfig.emailVerifiedKey, g = u[p ?? "email"] ? String(u[p ?? "email"]) : void 0, E = l ? d?.email : g, m = u[h] ? String(u[h]) : E;
			if (!m) throw r.logger.warn(`[oauth2:${f}] Failed to find user identifier for provider "${f}"`), new S();
			const O = {
				provider: f,
				first_name: u[this.providerConfig.firstNameKey],
				last_name: u[this.providerConfig.lastNameKey],
				email: E,
				external_identifier: m,
				role: c,
				auth_data: a.refresh_token && JSON.stringify({ refreshToken: a.refresh_token })
			}, y = void 0 === v ? void 0 : u[v], I = l ? d?.verified : y;
			return await r.auth.resolveSsoIdentity({
				knex: this.knex,
				schema: this.schema
			}, {
				logPrefix: `[oauth2:${f}]`,
				provider: f,
				identifier: m,
				email: E,
				requireVerifiedEmail: !1 !== this.providerConfig.requireVerifiedEmail,
				emailVerifiedClaim: I,
				userInfo: u,
				scope: a.scope ?? this.providerConfig.scope ?? D,
				updatePayload: U(O, this.providerConfig),
				createPayload: O,
				hookMeta: {
					identifier: m,
					provider: this.providerConfig.provider,
					providerPayload: {
						accessToken: a.access_token,
						idToken: a.id_token,
						userInfo: u
					}
				},
				allowPublicRegistration: _
			}, n);
		}
		async fetchPrimaryAddress(e, t) {
			const o = this.providerConfig.provider;
			let n;
			try {
				n = await this.client.requestResource(e, t, { headers: { Accept: "application/json" } });
			} catch (e) {
				throw A(e, "oauth2", o, r.logger);
			}
			const { statusCode: i = 0, body: a } = n;
			if ([
				401,
				403,
				404
			].includes(i)) return r.logger.warn(`[oauth2:${o}] ${JSON.stringify(e)} refused the addresses with a ${i}`), null;
			if (200 !== i) throw new $({
				service: "oauth2",
				reason: `${JSON.stringify(e)} answered ${i}`
			});
			let s;
			try {
				s = JSON.parse(String(a));
			} catch {
				s = void 0;
			}
			if (l = s, !Array.isArray(l) || !l.every((e) => "string" == typeof e?.email)) throw new $({
				service: "oauth2",
				reason: `${JSON.stringify(e)} answered no address list`
			});
			var l;
			return s.find(({ email: e, primary: r }) => r && !e.toLowerCase().endsWith("@users.noreply.github.com")) ?? null;
		}
		async login(e) {
			return this.refresh(e);
		}
		async refresh(e) {
			await w(e, {
				context: r,
				dbOptions: {
					knex: this.knex,
					schema: this.schema
				},
				protocolName: "oauth2",
				providerName: this.providerConfig.provider,
				readClient: () => this.client
			});
		}
	}
	return {
		protocolClass: n,
		createRouter: (e, t) => r.auth.createSsoAuthRouter(e, "oauth2", t)
	};
})]);
export { b as default };
