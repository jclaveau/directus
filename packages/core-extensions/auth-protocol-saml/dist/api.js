import * as e from "@authenio/samlify-node-xmllint";
import * as t from "samlify";
import n, { Router as o } from "express";
import r from "jsonwebtoken";
import { randomBytes as i } from "node:crypto";
var s = Object.create, a = Object.defineProperty, l = Object.getOwnPropertyDescriptor, c = Object.getOwnPropertyNames, d = Object.getPrototypeOf, u = Object.prototype.hasOwnProperty, p = (e, t) => () => (t || (e((t = { exports: {} }).exports, t), e = null), t.exports), f = (e, t, n) => (n = null != e ? s(d(e)) : {}, ((e, t, n, o) => {
	if (t && "object" == typeof t || "function" == typeof t) for (var r, i = c(t), s = 0, d = i.length; s < d; s++) r = i[s], u.call(e, r) || r === n || a(e, r, {
		get: ((e) => t[e]).bind(null, r),
		enumerable: !(o = l(t, r)) || o.enumerable
	});
	return e;
})(!t && e && e.__esModule && u.call(e, "default") ? n : a(n, "default", {
	value: e,
	enumerable: !0
}), e));
const E = [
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
], h = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_$/;
const S = "scalabus/1";
function y(e) {
	const t = /* @__PURE__ */ new Set();
	for (const { name: n } of e) {
		if (t.has(n)) throw new Error(`Bundle entries repeat the name ${JSON.stringify(n)}`);
		t.add(n);
	}
}
f(p((e, t) => {
	var n = 1e3, o = 60 * n, r = 60 * o, i = 24 * r, s = 7 * i, a = 365.25 * i;
	function l(e, t, n, o) {
		var r = t >= 1.5 * n;
		return Math.round(e / n) + " " + o + (r ? "s" : "");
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
				case "y": return l * a;
				case "weeks":
				case "week":
				case "w": return l * s;
				case "days":
				case "day":
				case "d": return l * i;
				case "hours":
				case "hour":
				case "hrs":
				case "hr":
				case "h": return l * r;
				case "minutes":
				case "minute":
				case "mins":
				case "min":
				case "m": return l * o;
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
		if ("number" === u && isFinite(e)) return t.long ? (c = e, (d = Math.abs(c)) >= i ? l(c, d, i, "day") : d >= r ? l(c, d, r, "hour") : d >= o ? l(c, d, o, "minute") : d >= n ? l(c, d, n, "second") : c + " ms") : function(e) {
			var t = Math.abs(e);
			return t >= i ? Math.round(e / i) + "d" : t >= r ? Math.round(e / r) + "h" : t >= o ? Math.round(e / o) + "m" : t >= n ? Math.round(e / n) + "s" : e + "ms";
		}(e);
		throw new Error("val is not a non-empty string or a valid number. val=" + JSON.stringify(e));
	};
})(), 1);
const g = (e, t, n = 500) => class extends Error {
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
let R = function(e) {
	return e.AccountLoginRequired = "ACCOUNT_LOGIN_REQUIRED", e.AddressNotProvided = "ADDRESS_NOT_PROVIDED", e.AddressNotVouched = "ADDRESS_NOT_VOUCHED", e.AddressOnOtherAccount = "ADDRESS_ON_OTHER_ACCOUNT", e.ContainsNullValues = "CONTAINS_NULL_VALUES", e.ContentTooLarge = "CONTENT_TOO_LARGE", e.DatabasePoolExhausted = "DATABASE_POOL_EXHAUSTED", e.Forbidden = "FORBIDDEN", e.IllegalAssetTransformation = "ILLEGAL_ASSET_TRANSFORMATION", e.Internal = "INTERNAL_SERVER_ERROR", e.InvalidCredentials = "INVALID_CREDENTIALS", e.InvalidForeignKey = "INVALID_FOREIGN_KEY", e.InvalidIp = "INVALID_IP", e.InvalidOtp = "INVALID_OTP", e.InvalidPayload = "INVALID_PAYLOAD", e.InvalidProvider = "INVALID_PROVIDER", e.InvalidAuthProviderConfig = "INVALID_AUTH_PROVIDER_CONFIG", e.InvalidQuery = "INVALID_QUERY", e.InvalidToken = "INVALID_TOKEN", e.ItemNotFound = "ITEM_NOT_FOUND", e.LimitExceeded = "LIMIT_EXCEEDED", e.MethodNotAllowed = "METHOD_NOT_ALLOWED", e.NotNullViolation = "NOT_NULL_VIOLATION", e.OutOfDate = "OUT_OF_DATE", e.ProofOfOtherBrowser = "PROOF_OF_OTHER_BROWSER", e.RangeNotSatisfiable = "RANGE_NOT_SATISFIABLE", e.ReauthenticationRequired = "REAUTHENTICATION_REQUIRED", e.RecordNotUnique = "RECORD_NOT_UNIQUE", e.RequestsExceeded = "REQUESTS_EXCEEDED", e.RouteNotFound = "ROUTE_NOT_FOUND", e.ServiceUnavailable = "SERVICE_UNAVAILABLE", e.TokenExpired = "TOKEN_EXPIRED", e.UnexpectedResponse = "UNEXPECTED_RESPONSE", e.UnprocessableContent = "UNPROCESSABLE_CONTENT", e.UnsupportedMediaType = "UNSUPPORTED_MEDIA_TYPE", e.UserSuspended = "USER_SUSPENDED", e.ValueOutOfRange = "VALUE_OUT_OF_RANGE", e.ValueTooLong = "VALUE_TOO_LONG", e;
}({});
R.ContainsNullValues, R.ContentTooLarge;
const T = (R.DatabasePoolExhausted, R.Forbidden, R.RequestsExceeded, R.IllegalAssetTransformation, R.Internal, g(R.InvalidCredentials, "Invalid user credentials.", 401)), A = (R.InvalidForeignKey, R.InvalidIp, R.InvalidOtp, g(R.InvalidPayload, ({ reason: e }) => `Invalid payload. ${e}.`, 400)), $ = (R.InvalidAuthProviderConfig, R.InvalidProvider, R.InvalidQuery, R.InvalidToken, R.ItemNotFound, R.LimitExceeded, R.MethodNotAllowed, R.NotNullViolation, R.OutOfDate, R.RangeNotSatisfiable, R.ReauthenticationRequired, R.RecordNotUnique, R.RouteNotFound, R.ServiceUnavailable, R.TokenExpired, R.UnexpectedResponse, R.UnprocessableContent, R.UnsupportedMediaType, R.UserSuspended, R.ValueOutOfRange, R.ValueTooLong, "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/");
function w(n) {
	const { auth: o, logger: r } = n;
	return t.setSchemaValidator(e), class extends o.PasswordAuthProtocol {
		sp;
		idp;
		config;
		constructor(e, n) {
			super(e, n), this.config = n;
			const r = `AUTH_${n.provider.toUpperCase()}`;
			this.sp = t.ServiceProvider(o.getConfigFromEnv(`${r}_SP`)), this.idp = t.IdentityProvider(o.getConfigFromEnv(`${r}_IDP`));
		}
		async getIdentity(e, t) {
			const { provider: n, emailKey: i, identifierKey: s, givenNameKey: a, familyNameKey: l, allowPublicRegistration: c } = this.config, d = e[i ?? `${$}emailaddress`], u = e[s || `${$}nameidentifier`];
			if (!u) throw r.warn(`[saml:${n}] Failed to find user identifier for provider "${n}"`), new T();
			const p = e[a ?? `${$}givenname`], f = e[l ?? `${$}surname`], E = u.toLowerCase();
			return await o.resolveSsoIdentity({
				knex: this.knex,
				schema: this.schema
			}, {
				logPrefix: `[saml:${n}]`,
				provider: n,
				identifier: E,
				email: d ? String(d) : void 0,
				requireVerifiedEmail: !1 !== this.config.requireVerifiedEmail,
				userInfo: { ...e },
				scope: null,
				updatePayload: {},
				createPayload: {
					provider: n,
					first_name: p,
					last_name: f,
					email: d,
					external_identifier: E,
					role: this.config.defaultRoleId
				},
				hookMeta: {
					identifier: E,
					provider: this.config.provider,
					providerPayload: { ...e }
				},
				allowPublicRegistration: c
			}, t);
		}
		async login(e) {}
	};
}
const C = {
	httpOnly: !0,
	sameSite: "none",
	secure: !0
};
function U(e, t, s) {
	const { auth: a, env: l, logger: c, services: d } = e, u = o(), p = () => a.getAuthProvider(t);
	return u.get("/", a.checkAuthRateLimit, a.asyncHandler(async (e, n) => {
		const o = e.query.redirect;
		if (!1 === a.isLoginRedirectAllowed(o, t)) throw new A({ reason: `URL "${o}" can't be used to redirect after login` });
		const l = "link" === s ? await a.readProvenLinkUser(e) : null, { sp: c, idp: d } = p(), { id: u, context: f } = c.createLoginRequest(d, "redirect"), E = i(32).toString("base64url"), O = {
			purpose: s,
			accountUserId: l,
			redirect: o ?? null,
			requestId: u,
			nonce: E
		};
		n.cookie(a.toFlowCookieName("saml", t, s), r.sign(O, a.getSecret(), {
			expiresIn: "5m",
			issuer: "directus"
		}), {
			...C,
			maxAge: 3e5
		});
		const _ = new URL(f);
		return _.searchParams.append("RelayState", E), n.redirect(_.toString());
	})), "login" !== s || (u.get("/metadata", a.asyncHandler(async (e, t) => {
		const { sp: n } = p();
		return t.header("Content-Type", "text/xml").send(n.getMetadata());
	})), u.post("/logout", a.asyncHandler(async (e, t) => {
		const { sp: n, idp: o } = p(), { context: r } = n.createLogoutRequest(o, "redirect", e.body), i = new d.AuthenticationService({
			accountability: e.accountability,
			schema: e.schema
		}), s = l.SESSION_COOKIE_NAME;
		return e.cookies[s] && (await i.logout(e.cookies[s]), t.clearCookie(s, a.SESSION_COOKIE_OPTIONS)), t.redirect(r);
	})), u.post("/acs", a.checkCallbackRateLimit, n.urlencoded({ extended: !1 }), a.asyncHandler(async (n, o, r) => {
		const i = n.body?.RelayState, s = function(e, t, n, o) {
			const { auth: r, logger: i } = e;
			if ("string" != typeof o) return null;
			for (const e of r.FLOW_PURPOSES) {
				const s = t.cookies?.[r.toFlowCookieName("saml", n, e)];
				if (void 0 === s) continue;
				let a;
				try {
					a = r.verifyJWT(s, r.getSecret());
				} catch (e) {
					i.warn(e, `[saml:${n}] Couldn't verify the SAML flow cookie`);
					continue;
				}
				if (a.nonce === o && a.purpose === e) return a;
			}
			return null;
		}(e, n, t, i), u = null === s ? function(e, t, n) {
			return "string" != typeof t ? null : (URL.canParse(t) || t.startsWith("/") && !t.startsWith("//")) && e.auth.isLoginRedirectAllowed(t, n) ? t : null;
		}(e, i, t) : s.redirect;
		if ("register" === s?.purpose && await a.spendRegistrationBudgetOrRedirect(n, o)) return;
		const f = `AUTH_${t.toUpperCase()}_MODE`, E = l[f] ?? "session";
		try {
			null !== s && o.clearCookie(a.toFlowCookieName("saml", t, s.purpose), C);
			const { sp: e, idp: i } = p(), { extract: f } = await e.parseLoginResponse(i, "post", n);
			if (null !== s && f.response?.inResponseTo !== s.requestId) throw c.warn(`[saml:${t}] The response answers another request than its flow's`), new T();
			const O = s?.purpose ?? "login";
			if ("link" === O) {
				const e = await p().getIdentity(f.attributes, {
					purpose: "link",
					accountUserId: s?.accountUserId ?? null,
					ip: n.accountability?.ip ?? null
				});
				return u ? o.redirect(u) : (o.locals.payload = { data: { id: e.id } }, r());
			}
			const _ = new d.AuthenticationService({
				accountability: n.accountability,
				schema: n.schema
			}), m = {
				session: "session" === E,
				purpose: O
			}, { accessToken: I, refreshToken: h, expires: S } = await _.login(t, f.attributes, m);
			return o.locals.payload = { data: {
				access_token: I,
				refresh_token: h,
				expires: S
			} }, u ? ("session" === E ? o.cookie(l.SESSION_COOKIE_NAME, I, a.SESSION_COOKIE_OPTIONS) : o.cookie(l.REFRESH_TOKEN_COOKIE_NAME, h, a.REFRESH_COOKIE_OPTIONS), o.redirect(u)) : r();
		} catch (e) {
			if (u) {
				let n = "UNKNOWN_EXCEPTION";
				return ((e, t) => {
					const n = "object" == typeof e && null !== e && !1 === Array.isArray(e) && "name" in e && "DirectusError" === e.name;
					return t ? n && "code" in e && e.code === t.toUpperCase() : n;
				})(e) ? n = e.code : c.warn(e, `[saml:${t}] Unexpected error during SAML login`), o.redirect(`${u.split("?")[0]}?reason=${n}`);
			}
			throw c.warn(e, `[saml:${t}] Unexpected error during SAML login`), e;
		}
	}), a.respond)), u;
}
var L = function(e) {
	if (Array.isArray(e)) return y(e), {
		format: S,
		entries: e
	};
	y(e.entries), function({ prefix: e, vars: t }) {
		if (!h.test(e)) throw new Error(`Env prefix ${JSON.stringify(e)} must be upper case words, each ending in one "_", like "SUBSCRIPTIONS_" or "SUBSCRIPTIONS_STRIPE_"`);
		if (E.some((t) => t === e)) throw new Error(`Env prefix ${JSON.stringify(e)} is core's.`);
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
		format: S,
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
}("saml", (e) => ({
	protocolClass: w(e),
	createRouter: (t, n) => {
		if ("reauthenticate" !== n) return U(e, t, n);
	}
}))]);
export { L as default };
