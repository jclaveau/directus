import { redisConfigAvailable } from "../redis/utils/redis-config-available.js";
import "../redis/index.js";
import { processesReportEnabled, requestedProcessDetails } from "../processes/lib/processes-config.js";
import database_default from "../database/index.js";
import { generateHash } from "../utils/generate-hash.js";
import { RevisionsService } from "../services/revisions.js";
import async_handler_default from "../utils/async-handler.js";
import { sanitizeQuery } from "../utils/sanitize-query.js";
import { assertHashWithinInstanceCosts } from "../utils/assert-hash-within-instance-costs.js";
import { cacheAuditEnabled } from "../utils/cache-audit-enabled.js";
import { pgbouncerReportEnabled, requestedPgBouncerDetails } from "../pgbouncer/lib/pgbouncer-config.js";
import "../pgbouncer/index.js";
import { autoscaleDrillEnabled } from "../processes/autoscale/lib/drill.js";
import "../processes/index.js";
import { CacheAuditOptionsSchema } from "../utils/cache-audit-options.js";
import { UtilsService } from "../services/utils.js";
import { ExportService, ImportService, exportMimeTypes } from "../services/import-export.js";
import { respond } from "../middleware/respond.js";
import collection_exists_default from "../middleware/collection-exists.js";
import { answerOnce } from "../utils/answer-once.js";
import { createBusboy } from "../utils/create-busboy.js";
import { InvalidPayloadError, InvalidQueryError, RouteNotFoundError, UnsupportedMediaTypeError } from "@directus/errors";
import { Router } from "express";
import argon2 from "argon2";
import Joi from "joi";
import { oneLine } from "@directus/utils";

//#region src/controllers/utils.ts
const router = Router();
const randomStringSchema = Joi.object({ length: Joi.number().integer().min(1).max(500).default(32) });
router.get("/random/string", async_handler_default(async (req, res) => {
	const { nanoid } = await import("nanoid");
	const { error, value } = randomStringSchema.validate(req.query, { allowUnknown: true });
	if (error) throw new InvalidQueryError({ reason: error.message });
	return res.json({ data: nanoid(value.length) });
}));
router.post("/hash/generate", async_handler_default(async (req, res) => {
	if (!req.body?.string) throw new InvalidPayloadError({ reason: `"string" is required` });
	const hash = await generateHash(req.body.string);
	return res.json({ data: hash });
}));
router.post("/hash/verify", async_handler_default(async (req, res) => {
	if (!req.body?.string) throw new InvalidPayloadError({ reason: `"string" is required` });
	if (!req.body?.hash) throw new InvalidPayloadError({ reason: `"hash" is required` });
	assertHashWithinInstanceCosts(req.body.hash);
	try {
		const result = await argon2.verify(req.body.hash, req.body.string);
		return res.json({ data: result });
	} catch {
		throw new InvalidPayloadError({ reason: `Invalid "hash" or "string"` });
	}
}));
const SortSchema = Joi.object({
	item: Joi.alternatives(Joi.string(), Joi.number()).required(),
	to: Joi.alternatives(Joi.string(), Joi.number()).required()
});
router.post("/sort/:collection", collection_exists_default, async_handler_default(async (req, res) => {
	const { error } = SortSchema.validate(req.body);
	if (error) throw new InvalidPayloadError({ reason: error.message });
	await new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	}).sort(req.collection, req.body);
	return res.status(200).end();
}));
router.post("/revert/:revision", async_handler_default(async (req, _res, next) => {
	await new RevisionsService({
		accountability: req.accountability,
		schema: req.schema
	}).revert(req.params["revision"]);
	next();
}), respond);
router.post("/import/:collection", collection_exists_default, async_handler_default(async (req, res, routeNext) => {
	const importSucceeded = Symbol("import succeeded");
	const answerRequest = answerOnce((outcome) => {
		if (outcome === importSucceeded) return res.status(200).end();
		return routeNext(outcome);
	});
	if (req.is("multipart/form-data") === false) throw new UnsupportedMediaTypeError({
		mediaType: req.headers["content-type"],
		where: "Content-Type header"
	});
	database_default().transaction((trx) => {
		return new Promise((resolveImport, rejectImport) => {
			const service = new ImportService({
				knex: trx,
				accountability: req.accountability,
				schema: req.schema
			});
			let headers;
			if (req.headers["content-type"]) headers = req.headers;
			else headers = {
				...req.headers,
				"content-type": "application/octet-stream"
			};
			const busboy = createBusboy(req, { headers });
			let fileCount = 0;
			let importedCount = 0;
			let isParserClosed = false;
			const answerImported = () => {
				if (isParserClosed && fileCount > 0 && importedCount === fileCount) resolveImport();
			};
			let previousImport = Promise.resolve();
			busboy.on("file", (_fieldname, fileStream, { mimeType }) => {
				fileCount++;
				previousImport = previousImport.then(async () => {
					if (busboy.destroyed) return;
					try {
						await service.import(req.params["collection"], mimeType, fileStream);
					} catch (err) {
						return busboy.emit("error", err);
					}
					importedCount++;
					return answerImported();
				});
			});
			busboy.on("error", (err) => rejectImport(err));
			busboy.on("close", () => {
				isParserClosed = true;
				if (fileCount === 0) return rejectImport(new InvalidPayloadError({ reason: "No files were included in the body" }));
				return answerImported();
			});
			req.pipe(busboy);
		});
	}).then(() => answerRequest(importSucceeded), answerRequest);
}));
router.post("/export/:collection", collection_exists_default, async_handler_default(async (req, _res, next) => {
	if (!req.body.query) throw new InvalidPayloadError({ reason: `"query" is required` });
	if (!req.body.format) throw new InvalidPayloadError({ reason: `"format" is required` });
	const exportFormats = Object.keys(exportMimeTypes);
	if (!exportFormats.includes(req.body.format)) throw new InvalidPayloadError({ reason: oneLine`
					Invalid format "${req.body.format}". Allowed:
					${exportFormats.join(", ")}
				` });
	const service = new ExportService({
		accountability: req.accountability,
		schema: req.schema
	});
	const sanitizedQuery = await sanitizeQuery(req.body.query, req.schema, req.accountability ?? null);
	service.exportToFile(req.params["collection"], sanitizedQuery, req.body.format, { file: req.body.file });
	return next();
}), respond);
const CacheClearSchema = Joi.object({ targets: Joi.array().items(Joi.string().valid("response", "system", "permissions", "locks")).single().default(["response"]) });
router.post("/cache/clear", async_handler_default(async (req, res) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	const { error, value } = CacheClearSchema.validate(req.query, { allowUnknown: true });
	if (error) throw new InvalidQueryError({ reason: error.message });
	const targets = "system" in req.query && (req.query["system"] === "" || Boolean(req.query["system"])) && !value.targets.includes("system") ? [...value.targets, "system"] : value.targets;
	await service.clearCache({ targets });
	res.status(200).end();
}));
router.get("/cache", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.getCacheEntries(req.query["window"]) };
	return next();
}), respond);
router.get("/cache/anomalies", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.getCacheAnomalies(req.query["window"]) };
	return next();
}), respond);
router.get("/cache/latencies", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.getCacheGroupLatencies(req.query["window"]) };
	return next();
}), respond);
router.get("/cache/timeseries", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.getCacheTimeseries(req.query["window"], req.query["buckets"]) };
	return next();
}), respond);
router.get("/cache/entry", async_handler_default(async (req, res) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	const key = req.query["key"];
	if (typeof key !== "string") throw new InvalidPayloadError({ reason: "A `key` query parameter is required" });
	res.json({ data: await service.readCacheEntry(key) });
}));
router.use(["/cache/audit", "/cache/audits"], (req, _res, next) => {
	if (cacheAuditEnabled()) return next();
	return next(new RouteNotFoundError({ path: req.originalUrl }));
});
router.post("/cache/audit", async_handler_default(async (req, res) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	const { error, value } = CacheAuditOptionsSchema.validate({
		...req.query,
		...req.body
	}, {
		allowUnknown: true,
		stripUnknown: true
	});
	if (error) throw new InvalidQueryError({ reason: error.message });
	res.json({ data: await service.auditCache(value) });
}));
router.get("/cache/audits", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.getCacheAudits(req.query["window"]) };
	return next();
}), respond);
router.get("/cache/audits/:id", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.getCacheAudit(req.params["id"], req.query) };
	return next();
}), respond);
router.get("/cache/audit/schedule", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.getCacheAuditSchedule() };
	return next();
}), respond);
router.get("/cache/audit/queue", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.getCacheAuditQueue() };
	return next();
}), respond);
router.patch("/cache/audit/schedule", async_handler_default(async (req, res) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	if (!req.body || "rule" in req.body === false) throw new InvalidPayloadError({ reason: "A `rule` is required: a cron rule, or null to clear the override" });
	res.json({ data: await service.updateCacheAuditSchedule(req.body.rule) });
}));
router.delete("/cache", async_handler_default(async (req, res) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	const key = req.query["key"];
	const path = req.query["path"];
	if (typeof key === "string") {
		await service.evictCacheEntry(key);
		res.status(200).json({ data: { evicted: 1 } });
		return;
	}
	if (typeof path === "string") {
		const evicted = await service.evictCacheEntriesForPath(path);
		res.status(200).json({ data: { evicted } });
		return;
	}
	throw new InvalidPayloadError({ reason: "A `key` or `path` query parameter is required to evict cache entries" });
}));
router.get("/cache/stats", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.getCacheStatsState() };
	return next();
}), respond);
router.patch("/cache/stats", async_handler_default(async (req, res) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	const enabled = req.body?.enabled;
	if (typeof enabled !== "boolean") throw new InvalidPayloadError({ reason: "An `enabled` boolean is required to toggle cache stats" });
	await service.setCacheStatsEnabled(enabled);
	res.status(200).json({ data: { enabled } });
}));
router.post("/cache/stats/truncate", async_handler_default(async (req, res) => {
	await new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	}).truncateCacheStats();
	res.status(200).json({ data: { truncated: true } });
}));
router.get("/cache/settings", async_handler_default(async (req, res, next) => {
	const utilsService = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await utilsService.readCacheSettings() };
	return next();
}), respond);
router.patch("/cache/settings", async_handler_default(async (req, res) => {
	const utilsService = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	const settingsPatch = req.body;
	if (typeof settingsPatch !== "object" || settingsPatch === null || Array.isArray(settingsPatch)) throw new InvalidPayloadError({ reason: "An object of cache settings is required" });
	const updatedSettings = await utilsService.updateCacheSettings(settingsPatch, "admin");
	res.status(200).json({ data: updatedSettings });
}));
router.delete("/cache/settings", async_handler_default(async (req, res) => {
	const utilsService = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	res.status(200).json({ data: await utilsService.clearCacheSettings() });
}));
if (redisConfigAvailable()) {
	router.get("/autoscale", async_handler_default(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema
		});
		res.locals["cache"] = false;
		res.locals["payload"] = { data: await service.readAutoscaleConfig() };
		return next();
	}), respond);
	router.patch("/autoscale", async_handler_default(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema
		});
		const patch = req.body;
		if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new InvalidPayloadError({ reason: "An object of autoscale configuration fields is required" });
		const updated = await service.updateAutoscaleConfig(patch, "admin");
		res.status(200).json({ data: updated });
	}));
	router.patch("/autoscale/supervisor", async_handler_default(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema
		});
		const patch = req.body;
		if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new InvalidPayloadError({ reason: "An object of supervisor options is required" });
		const updated = await service.updateSupervisorConfig(patch, "admin");
		res.status(200).json({ data: updated });
	}));
	router.delete("/autoscale", async_handler_default(async (req, res) => {
		await new UtilsService({
			accountability: req.accountability,
			schema: req.schema
		}).clearAutoscaleConfig();
		res.status(200).json({ data: { sharedSettings: null } });
	}));
	router.post("/autoscale/reload", async_handler_default(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema
		});
		res.status(200).json({ data: await service.startAutoscaleReload() });
	}));
}
if (autoscaleDrillEnabled() && redisConfigAvailable()) {
	router.get("/autoscale/drill", async_handler_default(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema
		});
		res.locals["cache"] = false;
		res.locals["payload"] = { data: await service.readAutoscaleDrill() };
		return next();
	}), respond);
	router.post("/autoscale/drill", async_handler_default(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema
		});
		const body = typeof req.body === "object" && req.body !== null && Array.isArray(req.body) === false ? req.body : {};
		const drill = await service.startAutoscaleDrill(body["seconds"], body["percent"]);
		res.status(200).json({ data: drill });
	}));
	router.delete("/autoscale/drill", async_handler_default(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema
		});
		res.status(200).json({ data: await service.stopAutoscaleDrill() });
	}));
}
if (processesReportEnabled()) router.get("/processes", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	const details = requestedProcessDetails(req.query["details"]);
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.readProcesses(details) };
	return next();
}), respond);
if (pgbouncerReportEnabled()) router.get("/pgbouncer", async_handler_default(async (req, res, next) => {
	const service = new UtilsService({
		accountability: req.accountability,
		schema: req.schema
	});
	const details = requestedPgBouncerDetails(req.query["details"]);
	res.locals["cache"] = false;
	res.locals["payload"] = { data: await service.readPgBouncer(details) };
	return next();
}), respond);
var utils_default = router;

//#endregion
export { utils_default as default };