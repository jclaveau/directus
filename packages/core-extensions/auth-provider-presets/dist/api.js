const e = [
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
], n = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_$/;
const s = "scalabus/1";
function E(e, t) {
	if ("object" != typeof t || null === t) throw new Error(`Auth provider preset entry ${JSON.stringify(e)} sets its variables in ${JSON.stringify(t)}, not an object`);
	for (const [r, i] of Object.entries(t)) if (![
		"string",
		"number",
		"boolean"
	].includes(typeof i)) throw new Error(`Auth provider preset entry ${JSON.stringify(e)} sets ${JSON.stringify(r)} to ${JSON.stringify(i)}, which is not a string, a number or a boolean`);
	return {
		type: "auth-provider-preset",
		name: e,
		config: t
	};
}
function a(e) {
	const t = /* @__PURE__ */ new Set();
	for (const { name: r } of e) {
		if (t.has(r)) throw new Error(`Bundle entries repeat the name ${JSON.stringify(r)}`);
		t.add(r);
	}
}
var _ = function(t) {
	if (Array.isArray(t)) return a(t), {
		format: s,
		entries: t
	};
	a(t.entries), function({ prefix: t, vars: r }) {
		if (!n.test(t)) throw new Error(`Env prefix ${JSON.stringify(t)} must be upper case words, each ending in one "_", like "SUBSCRIPTIONS_" or "SUBSCRIPTIONS_STRIPE_"`);
		if (e.some((e) => e === t)) throw new Error(`Env prefix ${JSON.stringify(t)} is core's.`);
		for (const e of Object.keys(r)) {
			if (e.endsWith("_")) throw new Error(`Env variable ${JSON.stringify(e)} must not end with "_"`);
			if (!e.startsWith(t)) throw new Error(`Env variable ${JSON.stringify(e)} is not named under its prefix ${JSON.stringify(t)}`);
		}
	}(t.env);
	const r = {
		prefix: t.env.prefix,
		vars: t.env.vars
	};
	return {
		format: s,
		entries: t.entries.map((e) => ({
			...e,
			env: e.env ?? r
		}))
	};
}([
	E("google", {
		PROTOCOL: "openid",
		ISSUER_URL: "https://accounts.google.com",
		LABEL: "Google",
		ICON: "google",
		MODE: "cookie"
	}),
	E("discord", {
		PROTOCOL: "oauth2",
		AUTHORIZE_URL: "https://discord.com/oauth2/authorize",
		ACCESS_URL: "https://discord.com/api/oauth2/token",
		PROFILE_URL: "https://discord.com/api/users/@me",
		SCOPE: "identify email",
		IDENTIFIER_KEY: "id",
		EMAIL_KEY: "email",
		EMAIL_VERIFIED_KEY: "verified",
		LABEL: "Discord",
		ICON: "discord",
		MODE: "cookie"
	}),
	E("github", {
		PROTOCOL: "oauth2",
		AUTHORIZE_URL: "https://github.com/login/oauth/authorize",
		ACCESS_URL: "https://github.com/login/oauth/access_token",
		PROFILE_URL: "https://api.github.com/user",
		EMAILS_URL: "https://api.github.com/user/emails",
		SCOPE: "read:user user:email",
		IDENTIFIER_KEY: "id",
		LABEL: "GitHub",
		ICON: "github",
		MODE: "cookie"
	})
]);
export { _ as default };
