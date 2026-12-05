import e from "ldapjs";
import { Router as t } from "express";
import n from "joi";
var i = Object.create, r = Object.defineProperty, o = Object.getOwnPropertyDescriptor, s = Object.getOwnPropertyNames, a = Object.getPrototypeOf, l = Object.prototype.hasOwnProperty, c = (e, t) => () => (t || (e((t = { exports: {} }).exports, t), e = null), t.exports), d = (e, t, n) => (n = null != e ? i(a(e)) : {}, ((e, t, n, i) => {
	if (t && "object" == typeof t || "function" == typeof t) for (var a, c = s(t), d = 0, u = c.length; d < u; d++) a = c[d], l.call(e, a) || a === n || r(e, a, {
		get: ((e) => t[e]).bind(null, a),
		enumerable: !(i = o(t, a)) || i.enumerable
	});
	return e;
})(!t && e && e.__esModule && l.call(e, "default") ? n : r(n, "default", {
	value: e,
	enumerable: !0
}), e));
const u = [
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
const E = "scalabus/1";
function I(e) {
	const t = /* @__PURE__ */ new Set();
	for (const { name: n } of e) {
		if (t.has(n)) throw new Error(`Bundle entries repeat the name ${JSON.stringify(n)}`);
		t.add(n);
	}
}
var _ = d(c((e, t) => {
	var n = 1e3, i = 60 * n, r = 60 * i, o = 24 * r, s = 7 * o, a = 365.25 * o;
	function l(e, t, n, i) {
		var r = t >= 1.5 * n;
		return Math.round(e / n) + " " + i + (r ? "s" : "");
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
				case "d": return l * o;
				case "hours":
				case "hour":
				case "hrs":
				case "hr":
				case "h": return l * r;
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
		if ("number" === u && isFinite(e)) return t.long ? (c = e, (d = Math.abs(c)) >= o ? l(c, d, o, "day") : d >= r ? l(c, d, r, "hour") : d >= i ? l(c, d, i, "minute") : d >= n ? l(c, d, n, "second") : c + " ms") : function(e) {
			var t = Math.abs(e);
			return t >= o ? Math.round(e / o) + "d" : t >= r ? Math.round(e / r) + "h" : t >= i ? Math.round(e / i) + "m" : t >= n ? Math.round(e / n) + "s" : e + "ms";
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
let g = function(e) {
	return e.ContainsNullValues = "CONTAINS_NULL_VALUES", e.ContentTooLarge = "CONTENT_TOO_LARGE", e.DatabasePoolExhausted = "DATABASE_POOL_EXHAUSTED", e.Forbidden = "FORBIDDEN", e.IllegalAssetTransformation = "ILLEGAL_ASSET_TRANSFORMATION", e.Internal = "INTERNAL_SERVER_ERROR", e.InvalidCredentials = "INVALID_CREDENTIALS", e.InvalidForeignKey = "INVALID_FOREIGN_KEY", e.InvalidIp = "INVALID_IP", e.InvalidOtp = "INVALID_OTP", e.InvalidPayload = "INVALID_PAYLOAD", e.InvalidProvider = "INVALID_PROVIDER", e.InvalidAuthProviderConfig = "INVALID_AUTH_PROVIDER_CONFIG", e.InvalidQuery = "INVALID_QUERY", e.InvalidToken = "INVALID_TOKEN", e.ItemNotFound = "ITEM_NOT_FOUND", e.LimitExceeded = "LIMIT_EXCEEDED", e.MethodNotAllowed = "METHOD_NOT_ALLOWED", e.NotNullViolation = "NOT_NULL_VIOLATION", e.OutOfDate = "OUT_OF_DATE", e.RangeNotSatisfiable = "RANGE_NOT_SATISFIABLE", e.RecordNotUnique = "RECORD_NOT_UNIQUE", e.RequestsExceeded = "REQUESTS_EXCEEDED", e.RouteNotFound = "ROUTE_NOT_FOUND", e.ServiceUnavailable = "SERVICE_UNAVAILABLE", e.TokenExpired = "TOKEN_EXPIRED", e.UnexpectedResponse = "UNEXPECTED_RESPONSE", e.UnprocessableContent = "UNPROCESSABLE_CONTENT", e.UnsupportedMediaType = "UNSUPPORTED_MEDIA_TYPE", e.UserSuspended = "USER_SUSPENDED", e.ValueOutOfRange = "VALUE_OUT_OF_RANGE", e.ValueTooLong = "VALUE_TOO_LONG", e;
}({});
g.ContainsNullValues, g.ContentTooLarge;
const w = (g.DatabasePoolExhausted, g.Forbidden, y(g.RequestsExceeded, (e) => `Too many requests, retry after ${(0, _.default)(e.reset.getTime() - Date.now())}.`, 429)), N = (g.IllegalAssetTransformation, g.Internal, y(g.InvalidCredentials, "Invalid user credentials.", 401)), b = (g.InvalidForeignKey, g.InvalidIp, g.InvalidOtp, y(g.InvalidPayload, ({ reason: e }) => `Invalid payload. ${e}.`, 400)), A = y(g.InvalidAuthProviderConfig, "Invalid config.", 503), S = (g.InvalidProvider, g.InvalidQuery, g.InvalidToken, g.ItemNotFound, g.LimitExceeded, g.MethodNotAllowed, g.NotNullViolation, g.OutOfDate, g.RangeNotSatisfiable, g.RecordNotUnique, g.RouteNotFound, y(g.ServiceUnavailable, ({ service: e, reason: t }) => `Service "${e}" is unavailable. ${t}.`, 503)), C = (g.TokenExpired, y(g.UnexpectedResponse, "Received an unexpected response.", 503)), R = (g.UnprocessableContent, g.UnsupportedMediaType, g.UserSuspended, g.ValueOutOfRange, g.ValueTooLong, (t) => t instanceof e.InappropriateAuthenticationError || t instanceof e.InvalidCredentialsError || t instanceof e.InsufficientAccessRightsError ? new N() : new S({
	service: "ldap",
	reason: `Service returned unexpected error: ${t.message}`
})), T = (e) => "object" == typeof e ? e[0] : e, $ = (e) => {
	const t = {};
	for (const { type: n, values: i } of e.pojo.attributes) t[n] = 1 === i.length ? i[0] : i;
	return t;
}, L = n.object({
	identifier: n.string().required(),
	password: n.string().required(),
	mode: n.string().valid("cookie", "json", "session"),
	otp: n.string()
}).unknown();
var U = function(e) {
	if (Array.isArray(e)) return I(e), {
		format: E,
		entries: e
	};
	I(e.entries), function({ prefix: e, vars: t }) {
		if (!v.test(e)) throw new Error(`Env prefix ${JSON.stringify(e)} must be upper case words, each ending in one "_", like "SUBSCRIPTIONS_" or "SUBSCRIPTIONS_STRIPE_"`);
		if (u.some((t) => t === e)) throw new Error(`Env prefix ${JSON.stringify(e)} is core's.`);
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
		format: E,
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
}("ldap", function(n) {
	const { auth: i, logger: r } = n, o = i.createRateLimiter("RATE_LIMITER", { keyPrefix: "ldap-bind" });
	class s extends i.AuthProtocol {
		bindClient;
		providerConfig;
		constructor(t, n) {
			super(t, n);
			const { bindDn: i, bindPassword: o, userDn: s, provider: a, clientUrl: l } = n;
			if (void 0 === i || void 0 === o || !s || !a || !l && !n.client?.socketPath) throw r.error(`[ldap:${a}] Invalid provider config`), new A({ provider: a });
			this.bindClient = e.createClient({
				url: l,
				reconnect: !0,
				..."object" == typeof n.client ? n.client : {}
			}), this.bindClient.on("error", (e) => {
				r.warn(e, `[ldap:${a}] Client error`);
			}), this.providerConfig = n;
		}
		async validateBindClient() {
			const { bindDn: e, bindPassword: t, provider: n } = this.providerConfig;
			return new Promise((i, o) => {
				this.bindClient.search(e, {}, (s, a) => {
					s ? o(R(s)) : (a.on("searchEntry", () => {
						i();
					}), a.on("error", () => {
						this.bindClient.bind(e, t, (e) => {
							if (!e) return void i();
							const t = R(e);
							((e, t) => {
								const n = "object" == typeof e && null !== e && !1 === Array.isArray(e) && "name" in e && "DirectusError" === e.name;
								return t ? n && "code" in e && e.code === t.toUpperCase() : n;
							})(t, g.InvalidCredentials) ? (r.warn(`[ldap:${n}] Invalid bind user`), o(new A({ provider: n }))) : o(t);
						});
					}), a.on("end", (e) => {
						0 !== e?.status && (r.warn(`[ldap:${n}] Failed to find bind user record`), o(new C()));
					}));
				});
			});
		}
		async fetchUserInfo(e, t, n) {
			const i = this.providerConfig.firstNameAttribute ?? "givenName", r = this.providerConfig.lastNameAttribute ?? "sn", o = this.providerConfig.mailAttribute ?? "mail";
			return new Promise((s, a) => {
				this.bindClient.search(e, {
					filter: t,
					scope: n,
					attributes: [
						"uid",
						i,
						r,
						o,
						"userAccountControl"
					]
				}, (e, t) => {
					e ? a(R(e)) : (t.on("searchEntry", (e) => {
						const t = $(e), n = {
							dn: e.pojo.objectName,
							userAccountControl: Number(T(t.userAccountControl) ?? 0)
						}, a = T(t[i]);
						a && (n.firstName = a);
						const l = T(t[r]);
						l && (n.lastName = l);
						const c = T(t[o]);
						c && (n.email = c);
						const d = T(t.uid);
						d && (n.uid = d), s(n);
					}), t.on("error", (e) => {
						a(R(e));
					}), t.on("end", () => {
						s(void 0);
					}));
				});
			});
		}
		async fetchUserGroups(e, t, n) {
			return new Promise((i, r) => {
				let o = [];
				this.bindClient.search(e, {
					filter: t,
					scope: n,
					attributes: ["cn"]
				}, (e, t) => {
					e ? r(R(e)) : (t.on("searchEntry", (e) => {
						const t = $(e).cn;
						Array.isArray(t) ? o = [...o, ...t] : t && o.push(t);
					}), t.on("error", (e) => {
						r(R(e));
					}), t.on("end", () => {
						i(o);
					}));
				});
			});
		}
		async getIdentity(t, n) {
			if (!t.identifier) throw new N();
			await this.validateBindClient();
			const { userDn: r, userScope: o, userAttribute: s, groupDn: a, groupScope: l, groupAttribute: c, defaultRoleId: d, syncUserInfo: u } = this.providerConfig, f = await this.fetchUserInfo(r, new e.EqualityFilter({
				attribute: s ?? "cn",
				value: t.identifier
			}), o ?? "one");
			if (!f?.dn) throw new N();
			let p;
			if (a) {
				const t = await this.fetchUserGroups(a, new e.EqualityFilter({
					attribute: c ?? "member",
					value: "memberuid" === c?.toLowerCase() && f.uid ? f.uid : f.dn
				}), l ?? "one");
				t.length && (p = await this.knex.select("id").from("directus_roles").whereRaw(`LOWER(??) IN (${t.map(() => "?")})`, ["name", ...t.map((e) => e.toLowerCase())]).first());
			}
			const h = {};
			if (a && (h.role = p?.id ?? d ?? null), u && (h.first_name = f.firstName, h.last_name = f.lastName, h.email = f.email), "login" !== n.purpose) {
				if (!t.password) throw new N();
				"register" === n.purpose && await i.readPublicRegistrationOrRefuse({
					knex: this.knex,
					schema: this.schema
				}, this.providerConfig.allowPublicRegistration), await this.bindWithAttemptLimit(f.dn, t.password);
			}
			return await i.resolveSsoIdentity({
				knex: this.knex,
				schema: this.schema
			}, {
				logPrefix: `[ldap:${this.providerConfig.provider}]`,
				provider: this.providerConfig.provider,
				identifier: f.dn,
				email: f.email,
				emailUnverified: i.isEmailUnverified(this.providerConfig, void 0),
				userInfo: { ...f },
				scope: null,
				updatePayload: h,
				createPayload: {
					provider: this.providerConfig.provider,
					first_name: f.firstName,
					last_name: f.lastName,
					email: f.email,
					external_identifier: f.dn,
					role: p?.id ?? d
				},
				hookMeta: {
					identifier: f.dn,
					provider: this.providerConfig.provider,
					providerPayload: {
						userInfo: f,
						userRole: p
					}
				},
				allowPublicRegistration: this.providerConfig.allowPublicRegistration
			}, n);
		}
		async verify(e, t) {
			if (e.identity?.kind !== this.identityKind || !t) throw new N();
			await this.bindAs(e.identity.value, t);
		}
		async bindWithAttemptLimit(e, t) {
			const { auth_login_attempts: r } = await new n.services.SettingsService({
				knex: this.knex,
				schema: this.schema
			}).readSingleton({ fields: ["auth_login_attempts"] });
			if (null == r) return await this.bindAs(e, t);
			const s = `${this.providerConfig.provider}:${e}`;
			o.points = r;
			try {
				await o.consume(s);
			} catch (e) {
				if (e instanceof i.RateLimiterRes) throw new w({
					limit: r,
					reset: new Date(Date.now() + e.msBeforeNext)
				});
				throw e;
			}
			await this.bindAs(e, t), await o.delete(s);
		}
		async bindAs(t, n) {
			if (!n) throw new N();
			return new Promise((i, r) => {
				const o = e.createClient({
					url: this.providerConfig.clientUrl,
					..."object" == typeof this.providerConfig.client ? this.providerConfig.client : {},
					reconnect: !1
				});
				o.on("error", (e) => {
					r(R(e));
				}), o.bind(t, n, (e) => {
					e ? r(R(e)) : i(), o.destroy();
				});
			});
		}
		async login(e, t) {
			await this.verify(e, t.password);
		}
		async refresh(e) {
			if (await this.validateBindClient(), !e.identity) throw new N();
			const t = await this.fetchUserInfo(e.identity.value);
			if (t?.userAccountControl && 8388626 & t.userAccountControl) throw new N();
		}
	}
	return {
		protocolClass: s,
		createRouter: (e, i) => function(e, n, i) {
			const { auth: r, env: o, services: s } = e, a = t();
			return a.post("/", r.asyncHandler(async (e, t, a) => {
				const l = r.createDefaultAccountability({ ip: r.getIPFromReq(e) }), c = e.get("user-agent")?.substring(0, 1024);
				c && (l.userAgent = c);
				const d = e.get("origin");
				d && (l.origin = d);
				const u = new s.AuthenticationService({
					accountability: l,
					schema: e.schema
				}), { error: f } = L.validate(e.body);
				if (f) throw new b({ reason: f.message });
				if ("link" === i) {
					const i = performance.now();
					let s;
					try {
						s = await r.getAuthProvider(n).getIdentity(e.body, {
							purpose: "link",
							linkUserId: r.readLinkSessionUser(e)
						});
					} catch (e) {
						throw await r.stall(o.LOGIN_STALL_TIME, i), e;
					}
					return t.locals.payload = { data: { id: s.id } }, a();
				}
				const p = e.body.mode ?? "json", { accessToken: h, refreshToken: m, expires: v } = await u.login(n, e.body, {
					session: "session" === p,
					otp: e.body?.otp,
					purpose: i
				}), E = {
					access_token: h,
					expires: v
				};
				return "json" === p && (E.refresh_token = m), "cookie" === p && t.cookie(o.REFRESH_TOKEN_COOKIE_NAME, m, r.REFRESH_COOKIE_OPTIONS), "session" === p && t.cookie(o.SESSION_COOKIE_NAME, h, r.SESSION_COOKIE_OPTIONS), t.locals.payload = { data: E }, a();
			}), r.respond), a;
		}(n, e, i)
	};
})]);
export { U as default };
