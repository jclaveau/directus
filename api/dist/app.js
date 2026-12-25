import { mergeWith } from "./utils/lodash-es-used.js";
import { getConfigFromEnv } from "./utils/get-config-from-env.js";
import { createExpressLogger, useLogger } from "./logger/index.js";
import { Url } from "./utils/url.js";
import { validateAttemptsWindowEnv, validateAuthProtocolsEnv, validateAuthProvidersEnv, validateAutoMigrateEnv, validateBytesEnv, validateChoiceEnv, validateCorsOriginEnv, validateCountEnv, validateDurationEnv, validateHeaderNameEnv, validateMarketplaceEnabledEnv, validateOutOfScopeFeaturesEnv, validateSupportAddressEnv, validateUnreadEnv, validateUserPageUrlsEnv } from "./utils/validate-env.js";
import { initCacheSettings, seedCacheSettings, validateCacheSettingsEnv } from "./cache-settings.js";
import { assertScopedCacheStoreSupported, warnFullPurgeDeprecated } from "./scoped-cache/config.js";
import { QUERY_AUDIT_LEVELS, QUERY_AUDIT_MIN_SIZE, queryAuditEnabled } from "./database/query-audit.js";
import { isInstalled, outstandingMigrationsOrExit, validateDatabaseConnection, validateDatabaseExtensions } from "./database/index.js";
import emitter_default from "./emitter.js";
import { initCacheConfig } from "./cache-config.js";
import { startScopedCachePurgeRecovery } from "./scoped-cache/purge.js";
import "./scoped-cache/index.js";
import { initNotificationEmails } from "./services/notifications.js";
import { getFlowManager } from "./flows.js";
import { getExtensionManager } from "./extensions/index.js";
import { refuseExtensionChangeInProduction } from "./middleware/refuse-extension-change-in-production.js";
import rate_limiter_global_default from "./middleware/rate-limiter-global.js";
import rate_limiter_ip_default, { resolvedRateLimiterCharge } from "./middleware/rate-limiter-ip.js";
import { initPoolHealthMirror } from "./processes/lib/pool-health.js";
import { UNDER_PRESSURE_REASON, shedUnderPressure } from "./middleware/shed-under-pressure.js";
import { assertPgBouncerConnections } from "./pgbouncer/lib/pgbouncer-config.js";
import "./pgbouncer/index.js";
import { initAutoscaleDrill } from "./processes/autoscale/lib/drill.js";
import { initSharedSettings } from "./processes/lib/shared-settings.js";
import { initProcessReports } from "./processes/lib/report-processes.js";
import "./processes/index.js";
import schedule from "./schedules/cache-audit.js";
import { registerAuthProviders } from "./auth.js";
import access_default from "./controllers/access.js";
import activity_default from "./controllers/activity.js";
import assets_default from "./controllers/assets.js";
import auth_default, { mountLoginRouters, mountReauthenticateRouters } from "./controllers/auth.js";
import collections_default from "./controllers/collections.js";
import comments_default from "./controllers/comments.js";
import dashboards_default from "./controllers/dashboards.js";
import extensions_default from "./controllers/extensions.js";
import fields_default from "./controllers/fields.js";
import files_default from "./controllers/files.js";
import flows_default from "./controllers/flows.js";
import folders_default from "./controllers/folders.js";
import graphql_default from "./controllers/graphql.js";
import items_default from "./controllers/items.js";
import metrics_default from "./controllers/metrics.js";
import not_found_default from "./controllers/not-found.js";
import notifications_default from "./controllers/notifications.js";
import operations_default from "./controllers/operations.js";
import panels_default from "./controllers/panels.js";
import permissions_default from "./controllers/permissions.js";
import policies_default from "./controllers/policies.js";
import presets_default from "./controllers/presets.js";
import relations_default from "./controllers/relations.js";
import auth_events_default from "./controllers/auth-events.js";
import revisions_default from "./controllers/revisions.js";
import roles_default from "./controllers/roles.js";
import schema_default from "./controllers/schema.js";
import server_default from "./controllers/server.js";
import settings_default from "./controllers/settings.js";
import shares_default from "./controllers/shares.js";
import system_mcp_default from "./controllers/system-mcp.js";
import translations_default from "./controllers/translations.js";
import tus_default from "./controllers/tus.js";
import users_default, { mountLinkAndRegisterRouters } from "./controllers/users.js";
import utils_default from "./controllers/utils.js";
import versions_default from "./controllers/versions.js";
import webhooks_default from "./controllers/webhooks.js";
import { flushCachesIfBuildChanged } from "./cache-build-identity.js";
import { coreMountPaths } from "./core-mounts.js";
import { initSharedSettingsGuard } from "./processes/lib/settings-guard.js";
import authenticate_default from "./middleware/authenticate.js";
import cache_default from "./middleware/cache.js";
import cors_default from "./middleware/cors.js";
import { errorHandler } from "./middleware/error-handler.js";
import extract_token_default from "./middleware/extract-token.js";
import query_audit_default from "./middleware/query-audit.js";
import request_store_default from "./middleware/request-store.js";
import sanitize_query_default from "./middleware/sanitize-query.js";
import schema_default$1 from "./middleware/schema.js";
import schedule$1 from "./schedules/cache-stats.js";
import schedule$2 from "./schedules/metrics.js";
import schedule$3 from "./schedules/retention.js";
import schedule$4 from "./schedules/scoped-cache-reap.js";
import schedule$5 from "./schedules/telemetry.js";
import schedule$6 from "./schedules/tus.js";
import { validateStorage } from "./utils/validate-storage.js";
import { createRequire } from "node:module";
import { useEnv } from "@directus/env";
import { InvalidPayloadError, ServiceUnavailableError } from "@directus/errors";
import { MutationBatchingModes } from "@directus/types";
import cookieParser from "cookie-parser";
import express from "express";
import { readFile } from "node:fs/promises";
import path from "node:path";
import qs from "qs";

//#region src/app.ts
const require = createRequire(import.meta.url);
async function createApp() {
	const env = useEnv();
	const logger = useLogger();
	const helmet = await import("helmet");
	validateDurationEnv(["CACHE_SCOPED_DEPLOY_FILL_PAUSE_MAX", "REAUTHENTICATION_TTL"]);
	validateAttemptsWindowEnv();
	validateCountEnv(["CACHE_SCOPED_MAX_ON_DELETE_ROWS"]);
	validateChoiceEnv("DEFAULT_MUTATION_BATCHING", MutationBatchingModes);
	validateCacheSettingsEnv();
	validateUnreadEnv();
	validateAutoMigrateEnv();
	validateMarketplaceEnabledEnv();
	validateOutOfScopeFeaturesEnv();
	validateAuthProvidersEnv();
	validateUserPageUrlsEnv();
	validateSupportAddressEnv();
	validateCorsOriginEnv();
	await validateDatabaseConnection();
	if (await isInstalled() === false) {
		logger.error(`Database doesn't have Directus tables installed.`);
		process.exit(1);
	}
	const outstanding = await outstandingMigrationsOrExit();
	if (outstanding.length > 0) logger.warn(`Database migrations have not all been run: ${outstanding.join(", ")}`);
	if (!env["SECRET"]) logger.warn(`"SECRET" env variable is missing. Using a random value instead. Tokens will not persist between restarts. This is not appropriate for production usage.`);
	if (!new Url(env["PUBLIC_URL"]).isAbsolute()) logger.warn("\"PUBLIC_URL\" should be a full URL");
	await validateDatabaseExtensions();
	await validateStorage();
	assertScopedCacheStoreSupported();
	warnFullPurgeDeprecated();
	const extensionManager = getExtensionManager();
	const flowManager = getFlowManager();
	await extensionManager.initialize();
	validateAuthProtocolsEnv();
	validateOutOfScopeFeaturesEnv();
	await registerAuthProviders();
	mountLoginRouters();
	mountReauthenticateRouters();
	mountLinkAndRegisterRouters();
	await flowManager.initialize();
	await seedCacheSettings();
	await flushCachesIfBuildChanged(extensionManager);
	startScopedCachePurgeRecovery();
	const app = express();
	app.disable("x-powered-by");
	app.set("trust proxy", env["IP_TRUST_PROXY"]);
	app.set("query parser", (str) => qs.parse(str, { depth: Number(env["QUERYSTRING_MAX_PARSE_DEPTH"]) }));
	if (queryAuditEnabled()) {
		validateHeaderNameEnv("QUERY_AUDIT_HEADER");
		validateChoiceEnv("QUERY_AUDIT_LEVEL", QUERY_AUDIT_LEVELS);
		validateBytesEnv(["QUERY_AUDIT_HEADER_MAX_SIZE"], QUERY_AUDIT_MIN_SIZE);
	}
	if (env["PRESSURE_LIMITER_ENABLED"]) {
		const sampleInterval = Number(env["PRESSURE_LIMITER_SAMPLE_INTERVAL"]);
		if (Number.isNaN(sampleInterval) === true || Number.isFinite(sampleInterval) === false) throw new Error(`Invalid value for PRESSURE_LIMITER_SAMPLE_INTERVAL environment variable`);
		app.use(shedUnderPressure({
			sampleInterval,
			maxEventLoopUtilization: env["PRESSURE_LIMITER_MAX_EVENT_LOOP_UTILIZATION"],
			maxEventLoopDelay: env["PRESSURE_LIMITER_MAX_EVENT_LOOP_DELAY"],
			maxMemoryRss: env["PRESSURE_LIMITER_MAX_MEMORY_RSS"],
			maxMemoryHeapUsed: env["PRESSURE_LIMITER_MAX_MEMORY_HEAP_USED"],
			error: new ServiceUnavailableError({
				service: "api",
				reason: UNDER_PRESSURE_REASON
			}),
			retryAfter: env["PRESSURE_LIMITER_RETRY_AFTER"]
		}));
	}
	app.use(helmet.contentSecurityPolicy(mergeWith({
		useDefaults: true,
		directives: {
			scriptSrc: ["'self'", "'unsafe-eval'"],
			upgradeInsecureRequests: null,
			workerSrc: ["'self'", "blob:"],
			childSrc: ["'self'", "blob:"],
			imgSrc: [
				"'self'",
				"data:",
				"blob:",
				"https://raw.githubusercontent.com",
				"https://avatars.githubusercontent.com"
			],
			mediaSrc: ["'self'"],
			connectSrc: [
				"'self'",
				"https://*",
				"wss://*"
			]
		}
	}, getConfigFromEnv("CONTENT_SECURITY_POLICY_"), (_defaultSources, envSources) => {
		return Array.isArray(envSources) ? envSources : void 0;
	})));
	if (env["HSTS_ENABLED"]) app.use(helmet.hsts(getConfigFromEnv("HSTS_", { omitPrefix: "HSTS_ENABLED" })));
	await emitter_default.emitInit("app.before", { app });
	await emitter_default.emitInit("middlewares.before", { app });
	app.use(createExpressLogger());
	app.use((_req, res, next) => {
		res.setHeader("X-Powered-By", "Directus");
		next();
	});
	if (env["CORS_ENABLED"] === true) app.use(cors_default);
	app.use(request_store_default);
	if (queryAuditEnabled()) app.use(query_audit_default);
	app.use((req, res, next) => {
		express.json({ limit: env["MAX_PAYLOAD_SIZE"] })(req, res, (err) => {
			if (err) return next(new InvalidPayloadError({ reason: err.message }));
			return next();
		});
	});
	app.use(cookieParser());
	app.use(extract_token_default);
	app.get("/", (_req, res, next) => {
		if (env["ROOT_REDIRECT"]) res.redirect(env["ROOT_REDIRECT"]);
		else next();
	});
	app.get("/robots.txt", (_, res) => {
		res.set("Content-Type", "text/plain");
		res.status(200);
		res.send(env["ROBOTS_TXT"]);
	});
	if (env["SERVE_APP"]) {
		const adminPath = require.resolve("@directus/app");
		const adminUrl = new Url(env["PUBLIC_URL"]).addPath("admin");
		const embeds = extensionManager.getEmbeds();
		const htmlWithVars = (await readFile(adminPath, "utf8")).replace(/<base \/>/, `<base href="${adminUrl.toString({ rootRelative: true })}/" />`).replace("<!-- directus-embed-head -->", embeds.head).replace("<!-- directus-embed-body -->", embeds.body);
		const sendHtml = (_req, res) => {
			res.setHeader("Cache-Control", "no-cache");
			res.setHeader("Vary", "Origin, Cache-Control");
			res.send(htmlWithVars);
		};
		const setStaticHeaders = (res) => {
			res.setHeader("Cache-Control", "max-age=31536000, immutable");
			res.setHeader("Vary", "Origin, Cache-Control");
		};
		app.get("/admin", sendHtml);
		app.use("/admin", express.static(path.join(adminPath, ".."), { setHeaders: setStaticHeaders }));
		app.use("/admin/*", sendHtml);
	}
	if (env["RATE_LIMITER_GLOBAL_ENABLED"] === true) app.use(rate_limiter_global_default);
	const rateLimiterCharge = env["RATE_LIMITER_ENABLED"] === true ? resolvedRateLimiterCharge() : null;
	const useRateLimiterWhenCharging = (charge) => {
		if (rateLimiterCharge === charge) app.use(rate_limiter_ip_default);
	};
	useRateLimiterWhenCharging("every-request");
	app.get("/server/ping", (_req, res) => res.send("pong"));
	app.use("/extensions/registry", refuseExtensionChangeInProduction);
	app.use(authenticate_default);
	app.use(schema_default$1);
	app.use(sanitize_query_default);
	app.use(cache_default);
	useRateLimiterWhenCharging("cache-misses");
	await emitter_default.emitInit("middlewares.after", { app });
	await emitter_default.emitInit("routes.before", { app });
	const coreRouters = {
		"/auth": auth_default,
		"/graphql": graphql_default,
		"/activity": activity_default,
		"/access": access_default,
		"/assets": assets_default,
		"/collections": collections_default,
		"/comments": comments_default,
		"/dashboards": dashboards_default,
		"/extensions": extensions_default,
		"/fields": fields_default,
		"/files/tus": tus_default,
		"/files": files_default,
		"/flows": flows_default,
		"/folders": folders_default,
		"/items": items_default,
		"/system-mcp": system_mcp_default,
		"/metrics": metrics_default,
		"/notifications": notifications_default,
		"/operations": operations_default,
		"/panels": panels_default,
		"/permissions": permissions_default,
		"/policies": policies_default,
		"/presets": presets_default,
		"/translations": translations_default,
		"/relations": relations_default,
		"/auth-events": auth_events_default,
		"/revisions": revisions_default,
		"/roles": roles_default,
		"/schema": schema_default,
		"/server": server_default,
		"/settings": settings_default,
		"/shares": shares_default,
		"/users": users_default,
		"/utils": utils_default,
		"/versions": versions_default,
		"/webhooks": webhooks_default
	};
	for (const path$1 of coreMountPaths()) app.use(path$1, coreRouters[path$1]);
	await emitter_default.emitInit("routes.custom.before", { app });
	app.use(extensionManager.getEndpointRouter());
	await emitter_default.emitInit("routes.custom.after", { app });
	app.use(not_found_default);
	app.use(errorHandler);
	await emitter_default.emitInit("routes.after", { app });
	await schedule$3();
	await schedule$5();
	await schedule$6();
	await schedule$2();
	await schedule$1();
	await schedule();
	await schedule$4();
	await initCacheConfig();
	await initCacheSettings();
	await initSharedSettings();
	initPoolHealthMirror();
	await initSharedSettingsGuard();
	await initProcessReports();
	initNotificationEmails();
	initAutoscaleDrill();
	assertPgBouncerConnections();
	await emitter_default.emitInit("app.after", { app });
	return app;
}

//#endregion
export { createApp as default };