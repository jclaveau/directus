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
], o = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_$/;
const s = "scalabus/1";
function S(e) {
	const r = /* @__PURE__ */ new Set();
	for (const { name: n } of e) {
		if (r.has(n)) throw new Error(`Bundle entries repeat the name ${JSON.stringify(n)}`);
		r.add(n);
	}
}
var a = function(r) {
	if (Array.isArray(r)) return S(r), {
		format: s,
		entries: r
	};
	S(r.entries), function({ prefix: r, vars: n }) {
		if (!o.test(r)) throw new Error(`Env prefix ${JSON.stringify(r)} must be upper case words, each ending in one "_", like "SUBSCRIPTIONS_" or "SUBSCRIPTIONS_STRIPE_"`);
		if (e.some((e) => e === r)) throw new Error(`Env prefix ${JSON.stringify(r)} is core's.`);
		for (const e of Object.keys(n)) {
			if (e.endsWith("_")) throw new Error(`Env variable ${JSON.stringify(e)} must not end with "_"`);
			if (!e.startsWith(r)) throw new Error(`Env variable ${JSON.stringify(e)} is not named under its prefix ${JSON.stringify(r)}`);
		}
	}(r.env);
	const n = {
		prefix: r.env.prefix,
		vars: r.env.vars
	};
	return {
		format: s,
		entries: r.entries.map((e) => ({
			...e,
			env: e.env ?? n
		}))
	};
}([function(e, r) {
	if ("object" != typeof r || null === r) throw new Error(`Auth provider preset entry ${JSON.stringify(e)} sets its variables in ${JSON.stringify(r)}, not an object`);
	for (const [n, t] of Object.entries(r)) if (![
		"string",
		"number",
		"boolean"
	].includes(typeof t)) throw new Error(`Auth provider preset entry ${JSON.stringify(e)} sets ${JSON.stringify(n)} to ${JSON.stringify(t)}, which is not a string, a number or a boolean`);
	return {
		type: "auth-provider-preset",
		name: e,
		config: r
	};
}("google", {
	PROTOCOL: "openid",
	ISSUER_URL: "https://accounts.google.com",
	LABEL: "Google",
	ICON: "google"
})]);
export { a as default };
