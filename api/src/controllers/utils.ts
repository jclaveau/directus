import {
	InvalidPayloadError,
	InvalidQueryError,
	RouteNotFoundError,
	UnsupportedMediaTypeError,
} from '@directus/errors';
import type { CacheFlushTarget } from '@directus/types';
import { oneLine } from '@directus/utils';
import argon2 from 'argon2';
import { Router } from 'express';
import Joi from 'joi';
import getDatabase from '../database/index.js';
import { autoscaleDrillEnabled } from '../processes/autoscale/lib/drill.js';
import collectionExists from '../middleware/collection-exists.js';
import { respond } from '../middleware/respond.js';
import {
	pgbouncerReportEnabled,
	requestedPgBouncerDetails,
} from '../pgbouncer/index.js';
import {
	processesReportEnabled,
	requestedProcessDetails,
} from '../processes/index.js';
import {
	ExportService,
	exportMimeTypes,
	ImportService,
} from '../services/import-export.js';
import { redisConfigAvailable } from '../redis/index.js';
import { RevisionsService } from '../services/revisions.js';
import { UtilsService } from '../services/utils.js';
import { answerOnce } from '../utils/answer-once.js';
import {
	assertHashWithinInstanceCosts,
} from '../utils/assert-hash-within-instance-costs.js';
import asyncHandler from '../utils/async-handler.js';
import { cacheAuditEnabled } from '../utils/cache-audit-enabled.js';
import { CacheAuditOptionsSchema } from '../utils/cache-audit-options.js';
import { createBusboy } from '../utils/create-busboy.js';
import { generateHash } from '../utils/generate-hash.js';
import { sanitizeQuery } from '../utils/sanitize-query.js';

const router = Router();

const randomStringSchema = Joi.object<{ length: number }>({
	length: Joi.number().integer().min(1).max(500).default(32),
});

router.get(
	'/random/string',
	asyncHandler(async (req, res) => {
		const { nanoid } = await import('nanoid');

		const { error, value } = randomStringSchema.validate(req.query, { allowUnknown: true });

		if (error) throw new InvalidQueryError({ reason: error.message });

		return res.json({ data: nanoid(value.length) });
	}),
);

router.post(
	'/hash/generate',
	asyncHandler(async (req, res) => {
		if (!req.body?.string) {
			throw new InvalidPayloadError({ reason: `"string" is required` });
		}

		const hash = await generateHash(req.body.string);

		return res.json({ data: hash });
	}),
);

router.post(
	'/hash/verify',
	asyncHandler(async (req, res) => {
		if (!req.body?.string) {
			throw new InvalidPayloadError({ reason: `"string" is required` });
		}

		if (!req.body?.hash) {
			throw new InvalidPayloadError({ reason: `"hash" is required` });
		}

		assertHashWithinInstanceCosts(req.body.hash);

		try {
			const result = await argon2.verify(req.body.hash, req.body.string);
			return res.json({ data: result });
		} catch {
			throw new InvalidPayloadError({ reason: `Invalid "hash" or "string"` });
		}
	}),
);

const SortSchema = Joi.object({
	item: Joi.alternatives(Joi.string(), Joi.number()).required(),
	to: Joi.alternatives(Joi.string(), Joi.number()).required(),
});

router.post(
	'/sort/:collection',
	collectionExists,
	asyncHandler(async (req, res) => {
		const { error } = SortSchema.validate(req.body);
		if (error) throw new InvalidPayloadError({ reason: error.message });

		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.sort(req.collection, req.body);

		return res.status(200).end();
	}),
);

router.post(
	'/revert/:revision',
	asyncHandler(async (req, _res, next) => {
		const service = new RevisionsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.revert(req.params['revision']!);
		next();
	}),
	respond,
);

router.post(
	'/import/:collection',
	collectionExists,
	asyncHandler(async (req, res, routeNext) => {
		const importSucceeded = Symbol('import succeeded');

		const answerRequest = answerOnce((outcome?: unknown) => {
			if (outcome === importSucceeded) {
				return res.status(200).end();
			}

			return routeNext(outcome);
		});

		if (req.is('multipart/form-data') === false) {
			throw new UnsupportedMediaTypeError({ mediaType: req.headers['content-type']!, where: 'Content-Type header' });
		}

		// every file of a body commits or rolls back with the others
		const importing = getDatabase().transaction((trx) => {
			return new Promise<void>((resolveImport, rejectImport) => {
				const service = new ImportService({
					knex: trx,
					accountability: req.accountability,
					schema: req.schema,
				});

				let headers;

				if (req.headers['content-type']) {
					headers = req.headers;
				}
				else {
					headers = {
						...req.headers,
						'content-type': 'application/octet-stream',
					};
				}

				const busboy = createBusboy(req, { headers });

				let fileCount = 0;
				let importedCount = 0;
				let isParserClosed = false;

				// a part imported before the next one's headers arrive must not answer yet
				const answerImported = () => {
					if (isParserClosed && fileCount > 0 && importedCount === fileCount) {
						resolveImport();
					}
				};

				// parts of one chunk are all parsed before the first import fails: each
				// waits for the previous one, so none starts once the body is refused
				let previousImport: Promise<unknown> = Promise.resolve();

				busboy.on('file', (_fieldname, fileStream, { mimeType }) => {
					fileCount++;

					previousImport = previousImport.then(async () => {
						if (busboy.destroyed) {
							return undefined;
						}

						try {
							await service.import(req.params['collection']!, mimeType, fileStream);
						}
						catch (err: any) {
							return busboy.emit('error', err);
						}

						importedCount++;
						return answerImported();
					});
				});

				busboy.on('error', (err: Error) => rejectImport(err));

				busboy.on('close', () => {
					isParserClosed = true;

					if (fileCount === 0) {
						const noFileError = new InvalidPayloadError({
							reason: 'No files were included in the body',
						});

						return rejectImport(noFileError);
					}

					return answerImported();
				});

				req.pipe(busboy);
			});
		});

		importing.then(() => answerRequest(importSucceeded), answerRequest);
	}),
);

router.post(
	'/export/:collection',
	collectionExists,
	asyncHandler(async (req, _res, next) => {
		if (!req.body.query) {
			throw new InvalidPayloadError({ reason: `"query" is required` });
		}

		if (!req.body.format) {
			throw new InvalidPayloadError({ reason: `"format" is required` });
		}

		const exportFormats = Object.keys(exportMimeTypes);

		// Checked before the export is scheduled: once it runs, the request has
		// been answered and the failure only reaches a notification.
		if (!exportFormats.includes(req.body.format)) {
			throw new InvalidPayloadError({
				reason: oneLine`
					Invalid format "${req.body.format}". Allowed:
					${exportFormats.join(', ')}
				`,
			});
		}

		const service = new ExportService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const sanitizedQuery = await sanitizeQuery(req.body.query, req.schema, req.accountability ?? null);

		// We're not awaiting this, as it's supposed to run async in the background
		service.exportToFile(req.params['collection']!, sanitizedQuery, req.body.format, {
			file: req.body.file,
		});

		return next();
	}),
	respond,
);

const CacheClearSchema = Joi.object<{ targets: CacheFlushTarget[] }>({
	targets: Joi.array()
		.items(Joi.string().valid('response', 'system', 'permissions', 'locks'))
		.single()
		.default(['response']),
});

router.post(
	'/cache/clear',
	asyncHandler(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const { error, value } = CacheClearSchema.validate(req.query, {
			allowUnknown: true,
		});

		if (error) {
			throw new InvalidQueryError({ reason: error.message });
		}

		// Retrocompat: the historical `?system` flag cleared the system cache on top of
		// the response cache, so map it onto the targets rather than break old callers.
		const legacySystem = 'system' in req.query
			&& (req.query['system'] === '' || Boolean(req.query['system']));

		const targets = legacySystem && !value.targets.includes('system')
			? [...value.targets, 'system' as const]
			: value.targets;

		await service.clearCache({ targets });

		res.status(200).end();
	}),
);

router.get(
	'/cache',
	asyncHandler(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		// Never cache the cache listing itself — it must reflect live state.
		res.locals['cache'] = false;

		res.locals['payload'] = {
			// `window` and `buckets` go through unread: the service reads both, so
			// this route and the MCP tool beside it cannot come to differ on what a
			// value means. A duration it cannot parse is a 400 naming it, where it
			// used to be answered with a silent fall back to the default window.
			data: await service.getCacheEntries(req.query['window']),
		};

		return next();
	}),
	respond,
);

router.get(
	'/cache/anomalies',
	asyncHandler(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.locals['cache'] = false;

		res.locals['payload'] = {
			data: await service.getCacheAnomalies(req.query['window']),
		};

		return next();
	}),
	respond,
);

router.get(
	'/cache/latencies',
	asyncHandler(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.locals['cache'] = false;

		res.locals['payload'] = {
			data: await service.getCacheGroupLatencies(req.query['window']),
		};

		return next();
	}),
	respond,
);

router.get(
	'/cache/timeseries',
	asyncHandler(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.locals['cache'] = false;

		res.locals['payload'] = {
			data: await service.getCacheTimeseries(
				req.query['window'],
				req.query['buckets'],
			),
		};

		return next();
	}),
	respond,
);

router.get(
	'/cache/entry',
	asyncHandler(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const key = req.query['key'];

		if (typeof key !== 'string') {
			throw new InvalidPayloadError({
				reason: 'A `key` query parameter is required',
			});
		}

		res.json({ data: await service.readCacheEntry(key) });
	}),
);

// The audit surface is absent, not forbidden, on a node with
// CACHE_AUDIT_ENABLED off: like `/system-mcp` on one that never opened it.
router.use(['/cache/audit', '/cache/audits'], (req, _res, next) => {
	if (cacheAuditEnabled()) {
		return next();
	}

	return next(new RouteNotFoundError({ path: req.originalUrl }));
});

router.post(
	'/cache/audit',
	asyncHandler(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		// Stripped, not passed: the run takes more options than a caller may
		// set (its time budget, where a replay goes).
		const { error, value } = CacheAuditOptionsSchema.validate(
			{ ...req.query, ...req.body },
			{ allowUnknown: true, stripUnknown: true },
		);

		if (error) {
			throw new InvalidQueryError({ reason: error.message });
		}

		res.json({ data: await service.auditCache(value) });
	}),
);

router.get(
	'/cache/audits',
	asyncHandler(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.locals['cache'] = false;

		res.locals['payload'] = {
			data: await service.getCacheAudits(req.query['window']),
		};

		return next();
	}),
	respond,
);

router.get(
	'/cache/audits/:id',
	asyncHandler(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.locals['cache'] = false;

		res.locals['payload'] = {
			data: await service.getCacheAudit(req.params['id'], req.query),
		};

		return next();
	}),
	respond,
);

router.get(
	'/cache/audit/schedule',
	asyncHandler(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.locals['cache'] = false;
		res.locals['payload'] = { data: await service.getCacheAuditSchedule() };

		return next();
	}),
	respond,
);

router.get(
	'/cache/audit/queue',
	asyncHandler(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.locals['cache'] = false;
		res.locals['payload'] = { data: await service.getCacheAuditQueue() };

		return next();
	}),
	respond,
);

router.patch(
	'/cache/audit/schedule',
	asyncHandler(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		if (!req.body || 'rule' in req.body === false) {
			throw new InvalidPayloadError({
				reason: 'A `rule` is required: a cron rule, or null to clear the override',
			});
		}

		res.json({ data: await service.updateCacheAuditSchedule(req.body.rule) });
	}),
);

router.delete(
	'/cache',
	asyncHandler(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const key = req.query['key'];
		const path = req.query['path'];

		if (typeof key === 'string') {
			await service.evictCacheEntry(key);
			res.status(200).json({ data: { evicted: 1 } });
			return;
		}

		if (typeof path === 'string') {
			const evicted = await service.evictCacheEntriesForPath(path);
			res.status(200).json({ data: { evicted } });
			return;
		}

		throw new InvalidPayloadError({
			reason: 'A `key` or `path` query parameter is required to evict cache entries',
		});
	}),
);

router.get(
	'/cache/stats',
	asyncHandler(async (req, res, next) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.locals['cache'] = false;
		res.locals['payload'] = { data: await service.getCacheStatsState() };

		return next();
	}),
	respond,
);

router.patch(
	'/cache/stats',
	asyncHandler(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const enabled = req.body?.enabled;

		if (typeof enabled !== 'boolean') {
			throw new InvalidPayloadError({
				reason: 'An `enabled` boolean is required to toggle cache stats',
			});
		}

		await service.setCacheStatsEnabled(enabled);
		res.status(200).json({ data: { enabled } });
		return;
	}),
);

router.post(
	'/cache/stats/truncate',
	asyncHandler(async (req, res) => {
		const service = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		await service.truncateCacheStats();
		res.status(200).json({ data: { truncated: true } });
		return;
	}),
);

router.get(
	'/cache/settings',
	asyncHandler(async (req, res, next) => {
		const utilsService = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.locals['cache'] = false;
		res.locals['payload'] = { data: await utilsService.readCacheSettings() };

		return next();
	}),
	respond,
);

router.patch(
	'/cache/settings',
	asyncHandler(async (req, res) => {
		const utilsService = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		const settingsPatch: unknown = req.body;

		if (
			typeof settingsPatch !== 'object'
			|| settingsPatch === null
			|| Array.isArray(settingsPatch)
		) {
			throw new InvalidPayloadError({
				reason: 'An object of cache settings is required',
			});
		}

		const updatedSettings = await utilsService.updateCacheSettings(
			settingsPatch as Record<string, unknown>,
			'admin',
		);

		res.status(200).json({ data: updatedSettings });
		return;
	}),
);

router.delete(
	'/cache/settings',
	asyncHandler(async (req, res) => {
		const utilsService = new UtilsService({
			accountability: req.accountability,
			schema: req.schema,
		});

		res.status(200).json({ data: await utilsService.clearCacheSettings() });
		return;
	}),
);

// These serve one panel, and its subject is a pool this worker reaches only
// over the bus — which without Redis is an emitter it shares with nobody. The
// process that scales is found over it and the restart below is asked for over
// it, so a deployment without Redis carries no panel rather than a page showing
// a form where the pool it describes should be.
//
// Not the only door onto what the panel writes: these settings are columns of
// `directus_settings`, so a settings write reaches them in any deployment, and
// the guard on that write is what holds the two doors to the same answer.
if (redisConfigAvailable()) {
	router.get(
		'/autoscale',
		asyncHandler(async (req, res, next) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			res.locals['cache'] = false;
			res.locals['payload'] = { data: await service.readAutoscaleConfig() };

			return next();
		}),
		respond,
	);

	router.patch(
		'/autoscale',
		asyncHandler(async (req, res) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			const patch: unknown = req.body;

			if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
				throw new InvalidPayloadError({
					reason: 'An object of autoscale configuration fields is required',
				});
			}

			const updated = await service.updateAutoscaleConfig(
				patch as Record<string, unknown>,
				'admin',
			);

			res.status(200).json({ data: updated });
			return;
		}),
	);

	router.patch(
		'/autoscale/supervisor',
		asyncHandler(async (req, res) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			const patch: unknown = req.body;

			if (typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
				throw new InvalidPayloadError({
					reason: 'An object of supervisor options is required',
				});
			}

			const updated = await service.updateSupervisorConfig(
				patch as Record<string, unknown>,
				'admin',
			);

			res.status(200).json({ data: updated });
			return;
		}),
	);

	router.delete(
		'/autoscale',
		asyncHandler(async (req, res) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			await service.clearAutoscaleConfig();
			res.status(200).json({ data: { sharedSettings: null } });
			return;
		}),
	);

	// The restart reaches the process that scales the pool over the bus, which
	// without Redis is an emitter this worker shares with nobody.
	router.post(
		'/autoscale/reload',
		asyncHandler(async (req, res) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			res.status(200).json({ data: await service.startAutoscaleReload() });
			return;
		}),
	);
}

// The drill reaches the pool over the bus, which without Redis is an emitter this
// worker shares with nobody: a deployment lacking either the flag or Redis has no
// drill to offer rather than one that would load a single worker.
if (autoscaleDrillEnabled() && redisConfigAvailable()) {
	router.get(
		'/autoscale/drill',
		asyncHandler(async (req, res, next) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			res.locals['cache'] = false;
			res.locals['payload'] = { data: await service.readAutoscaleDrill() };

			return next();
		}),
		respond,
	);

	router.post(
		'/autoscale/drill',
		asyncHandler(async (req, res) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			const body: Record<string, unknown> = typeof req.body === 'object'
				&& req.body !== null
				&& Array.isArray(req.body) === false
				? req.body as Record<string, unknown>
				: {};

			const drill = await service.startAutoscaleDrill(
				body['seconds'],
				body['percent'],
			);

			res.status(200).json({ data: drill });
			return;
		}),
	);

	router.delete(
		'/autoscale/drill',
		asyncHandler(async (req, res) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			res.status(200).json({ data: await service.stopAutoscaleDrill() });
			return;
		}),
	);
}

// Registered only where the report is turned on, so a deployment that disabled it
// answers a plain 404 — the endpoint is absent, not merely refusing.
if (processesReportEnabled()) {
	router.get(
		'/processes',
		asyncHandler(async (req, res, next) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			const details = requestedProcessDetails(req.query['details']);

			// Live supervisor state; a cached copy would be worse than none.
			res.locals['cache'] = false;
			res.locals['payload'] = { data: await service.readProcesses(details) };

			return next();
		}),
		respond,
	);
}

// Same gate as the processes report: no pooler configured, no endpoint.
if (pgbouncerReportEnabled()) {
	router.get(
		'/pgbouncer',
		asyncHandler(async (req, res, next) => {
			const service = new UtilsService({
				accountability: req.accountability,
				schema: req.schema,
			});

			const details = requestedPgBouncerDetails(req.query['details']);

			// Live pool state; a cached copy would be worse than none.
			res.locals['cache'] = false;
			res.locals['payload'] = { data: await service.readPgBouncer(details) };

			return next();
		}),
		respond,
	);
}

export default router;
