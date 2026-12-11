import { useEnv } from '@directus/env';
import type { AbstractServiceOptions, Accountability, SchemaOverview } from '@directus/types';
import { toBoolean } from '@directus/utils';
import { version } from 'directus/version';
import type { Knex } from 'knex';
import { Readable } from 'node:stream';
import { performance } from 'node:perf_hooks';
import { getCache } from '../cache.js';
import { RESUMABLE_UPLOADS } from '../constants.js';
import getDatabase, { hasDatabaseConnection } from '../database/index.js';
import { useLogger } from '../logger/index.js';
import getMailer from '../mailer.js';
import {
	isMarketplaceEnabled,
} from '../middleware/refuse-extension-change-in-production.js';
import { rateLimiterGlobal } from '../middleware/rate-limiter-global.js';
import { rateLimiter } from '../middleware/rate-limiter-ip.js';
import { outstandingMigrationsHoldingHealth } from '../outstanding-migrations.js';
import {
	poolHasComeUp,
	poolHealthReading,
} from '../processes/lib/pool-health.js';
import { SERVER_ONLINE } from '../server.js';
import { getStorage } from '../storage/index.js';
import { getAllowedLogLevels } from '../utils/get-allowed-log-levels.js';
import { merge } from '../utils/lodash-es-used.js';
import { SettingsService } from './settings.js';
import { responseCacheWanted } from '../cache-settings.js';

const env = useEnv();
const logger = useLogger();

/** `"Scalabus" <hello@proton.me>` → `hello@proton.me` */
function readContactAddress(mailSender: unknown): string | null {
	const senderText = String(mailSender ?? '');

	return /<([^>]+)>/.exec(senderText)?.[1] ?? (senderText || null);
}

export class ServerService {
	knex: Knex;
	accountability: Accountability | null;
	settingsService: SettingsService;
	schema: SchemaOverview;

	constructor(options: AbstractServiceOptions) {
		this.knex = options.knex || getDatabase();
		this.accountability = options.accountability || null;
		this.schema = options.schema;
		this.settingsService = new SettingsService({ knex: this.knex, schema: this.schema });
	}

	async serverInfo(): Promise<Record<string, any>> {
		const info: Record<string, any> = {};

		const projectInfo = await this.settingsService.readSingleton({
			fields: [
				'project_name',
				'project_descriptor',
				'project_logo',
				'project_color',
				'default_appearance',
				'default_theme_light',
				'default_theme_dark',
				'theme_light_overrides',
				'theme_dark_overrides',
				'default_language',
				'public_foreground',
				'public_background.id',
				'public_background.type',
				'public_favicon',
				'public_note',
				'custom_css',
				'public_registration',
				'public_registration_verify_email',
			],
		});

		info['project'] = projectInfo;
		info['contactAddress'] = readContactAddress(env['EMAIL_FROM']);

		if (this.accountability?.user) {
			if (env['RATE_LIMITER_ENABLED']) {
				info['rateLimit'] = {
					points: env['RATE_LIMITER_POINTS'],
					duration: env['RATE_LIMITER_DURATION'],
				};
			} else {
				info['rateLimit'] = false;
			}

			if (env['RATE_LIMITER_GLOBAL_ENABLED']) {
				info['rateLimitGlobal'] = {
					points: env['RATE_LIMITER_GLOBAL_POINTS'],
					duration: env['RATE_LIMITER_GLOBAL_DURATION'],
				};
			} else {
				info['rateLimitGlobal'] = false;
			}

			info['extensions'] = {
				limit: env['EXTENSIONS_LIMIT'] ?? null,
				marketplace: isMarketplaceEnabled(),
			};

			info['queryLimit'] = {
				default: env['QUERY_LIMIT_DEFAULT'],
				max: Number.isFinite(env['QUERY_LIMIT_MAX']) ? env['QUERY_LIMIT_MAX'] : -1,
			};

			if (toBoolean(env['WEBSOCKETS_ENABLED'])) {
				info['websocket'] = {};

				info['websocket'].rest = toBoolean(env['WEBSOCKETS_REST_ENABLED'])
					? {
							authentication: env['WEBSOCKETS_REST_AUTH'],
							path: env['WEBSOCKETS_REST_PATH'],
						}
					: false;

				info['websocket'].graphql = toBoolean(env['WEBSOCKETS_GRAPHQL_ENABLED'])
					? {
							authentication: env['WEBSOCKETS_GRAPHQL_AUTH'],
							path: env['WEBSOCKETS_GRAPHQL_PATH'],
						}
					: false;

				info['websocket'].heartbeat = toBoolean(env['WEBSOCKETS_HEARTBEAT_ENABLED'])
					? env['WEBSOCKETS_HEARTBEAT_PERIOD']
					: false;

				info['websocket'].logs =
					toBoolean(env['WEBSOCKETS_LOGS_ENABLED']) && this.accountability.admin
						? {
								allowedLogLevels: getAllowedLogLevels(
									env['WEBSOCKETS_LOGS_LEVEL'] || 'info',
								),
							}
						: false;
			} else {
				info['websocket'] = false;
			}

			if (RESUMABLE_UPLOADS.ENABLED) {
				info['uploads'] = {
					chunkSize: RESUMABLE_UPLOADS.CHUNK_SIZE,
				};
			}

			info['version'] = version;
		}

		return info;
	}

	async health(): Promise<Record<string, any>> {
		const { nanoid } = await import('nanoid');

		const checkID = nanoid(5);

		// Based on https://tools.ietf.org/id/draft-inadarei-api-health-check-05.html#name-componenttype
		type HealthData = {
			status: 'ok' | 'warn' | 'error';
			releaseId: string;
			serviceId: string;
			checks: {
				[service: string]: HealthCheck[];
			};
		};

		type HealthCheck = {
			componentType: 'system' | 'datastore' | 'objectstore' | 'email' | 'cache' | 'ratelimiter';
			observedValue?: number | string | boolean;
			observedUnit?: string;
			status: 'ok' | 'warn' | 'error';
			output?: any;
			threshold?: number;
		};

		const data: HealthData = {
			status: 'ok',
			releaseId: version,
			serviceId: env['PUBLIC_URL'],
			checks: merge(
				...(await Promise.all([
					testDatabase(),
					testCache(),
					testRateLimiter(),
					testRateLimiterGlobal(),
					testStorage(),
					testEmail(),
				])),
			),
		};

		if (SERVER_ONLINE === false) {
			data.status = 'error';
		}

		for (const [service, healthData] of Object.entries(data.checks)) {
			for (const healthCheck of healthData) {
				if (healthCheck.status === 'warn' && data.status === 'ok') {
					logger.warn(
						`${service} in WARN state, the observed value ${healthCheck.observedValue} is above the threshold of ${healthCheck.threshold}${healthCheck.observedUnit}`,
					);

					data.status = 'warn';
					continue;
				}

				if (healthCheck.status === 'error' && (data.status === 'ok' || data.status === 'warn')) {
					logger.error(healthCheck.output, '%s in ERROR state', service);
					data.status = 'error';
					break;
				}
			}

			// No need to continue checking if parent status is already error
			if (data.status === 'error') break;
		}

		// After the logging loop, like the migrations below: a probe answers on
		// whatever interval a platform polls at, and the autoscaler already says
		// this once per change in the log of the process that measured it.
		const pool = poolHealthReading();

		if (poolHasComeUp() === false) {
			// An error, so a platform gating a switchover on this holds the
			// deployment back and leaves the previous one serving. A deployment
			// that asked for a prewarm and cannot reach it is answering its
			// first requests with a fraction of the pool it was told to have,
			// which is the failure prewarm was added to prevent.
			data.status = 'error';

			data.checks['processes:pool'] = [
				{
					componentType: 'system',
					status: 'error',
					observedValue: pool?.onlineWorkers ?? 0,
					observedUnit: 'workers',
					output: 'The pool has not reached the size it serves with',
				},
			];
		}
		else if (pool !== null && pool.failedWorkers > 0) {
			// A warning rather than an error, so the 200 stands. The workers
			// this one is answering for are serving: taking the service out of
			// rotation for the ones that are not would answer a pool that lost
			// a worker by dropping the rest of it.
			if (data.status === 'ok') {
				data.status = 'warn';
			}

			data.checks['processes:pool'] = [
				{
					componentType: 'system',
					status: 'warn',
					observedValue: pool.failedWorkers,
					observedUnit: 'workers',
					output: 'The supervisor could not keep every worker running',
				},
			];
		}

		// After the logging loop so a red health poll does not re-log the same line on
		// every probe; the watch logs the reading once per check instead.
		const outstanding = outstandingMigrationsHoldingHealth();

		if (outstanding === undefined || outstanding.length > 0) {
			data.status = 'error';

			data.checks['migrations'] = [
				{
					componentType: 'datastore',
					status: 'error',
					observedValue: outstanding?.join(', ') ?? 'unknown',
					output: 'Database migrations have not all been run',
				},
			];
		}

		if (this.accountability?.admin !== true) {
			return { status: data.status };
		} else {
			return data;
		}

		async function testDatabase(): Promise<Record<string, HealthCheck[]>> {
			const database = getDatabase();
			const client = env['DB_CLIENT'];

			const checks: Record<string, HealthCheck[]> = {};

			// Response time
			// ----------------------------------------------------------------------------------------
			checks[`${client}:responseTime`] = [
				{
					status: 'ok',
					componentType: 'datastore',
					observedUnit: 'ms',
					observedValue: 0,
					threshold: env['DB_HEALTHCHECK_THRESHOLD'] ? +env['DB_HEALTHCHECK_THRESHOLD'] : 150,
				},
			];

			const startTime = performance.now();

			if (await hasDatabaseConnection()) {
				checks[`${client}:responseTime`]![0]!.status = 'ok';
			} else {
				checks[`${client}:responseTime`]![0]!.status = 'error';
				checks[`${client}:responseTime`]![0]!.output = `Can't connect to the database.`;
			}

			const endTime = performance.now();
			checks[`${client}:responseTime`]![0]!.observedValue = +(endTime - startTime).toFixed(3);

			if (
				Number(checks[`${client}:responseTime`]![0]!.observedValue!) >
					checks[`${client}:responseTime`]![0]!.threshold! &&
				checks[`${client}:responseTime`]![0]!.status !== 'error'
			) {
				checks[`${client}:responseTime`]![0]!.status = 'warn';
			}

			checks[`${client}:connectionsAvailable`] = [
				{
					status: 'ok',
					componentType: 'datastore',
					observedValue: database.client.pool.numFree(),
				},
			];

			checks[`${client}:connectionsUsed`] = [
				{
					status: 'ok',
					componentType: 'datastore',
					observedValue: database.client.pool.numUsed(),
				},
			];

			return checks;
		}

		async function testCache(): Promise<Record<string, HealthCheck[]>> {
			if (responseCacheWanted() === false) {
				return {};
			}

			const { cache } = getCache();

			const checks: Record<string, HealthCheck[]> = {
				'cache:responseTime': [
					{
						status: 'ok',
						componentType: 'cache',
						observedValue: 0,
						observedUnit: 'ms',
						threshold: env['CACHE_HEALTHCHECK_THRESHOLD'] || 150,
					},
				],
			};

			const startTime = performance.now();

			try {
				await cache!.set(`health-${checkID}`, true, 5);
				await cache!.delete(`health-${checkID}`);
			} catch (err: any) {
				checks['cache:responseTime']![0]!.status = 'error';
				checks['cache:responseTime']![0]!.output = err;
			} finally {
				const endTime = performance.now();
				checks['cache:responseTime']![0]!.observedValue = +(endTime - startTime).toFixed(3);

				if (
					checks['cache:responseTime']![0]!.observedValue > checks['cache:responseTime']![0]!.threshold! &&
					checks['cache:responseTime']![0]!.status !== 'error'
				) {
					checks['cache:responseTime']![0]!.status = 'warn';
				}
			}

			return checks;
		}

		async function testRateLimiter(): Promise<Record<string, HealthCheck[]>> {
			if (env['RATE_LIMITER_ENABLED'] !== true) {
				return {};
			}

			const checks: Record<string, HealthCheck[]> = {
				'rateLimiter:responseTime': [
					{
						status: 'ok',
						componentType: 'ratelimiter',
						observedValue: 0,
						observedUnit: 'ms',
						threshold: env['RATE_LIMITER_HEALTHCHECK_THRESHOLD'] ? +env['RATE_LIMITER_HEALTHCHECK_THRESHOLD'] : 150,
					},
				],
			};

			const startTime = performance.now();

			try {
				await rateLimiter.consume(`health-${checkID}`, 1);
				await rateLimiter.delete(`health-${checkID}`);
			} catch (err: any) {
				checks['rateLimiter:responseTime']![0]!.status = 'error';
				checks['rateLimiter:responseTime']![0]!.output = err;
			} finally {
				const endTime = performance.now();
				checks['rateLimiter:responseTime']![0]!.observedValue = +(endTime - startTime).toFixed(3);

				if (
					checks['rateLimiter:responseTime']![0]!.observedValue > checks['rateLimiter:responseTime']![0]!.threshold! &&
					checks['rateLimiter:responseTime']![0]!.status !== 'error'
				) {
					checks['rateLimiter:responseTime']![0]!.status = 'warn';
				}
			}

			return checks;
		}

		async function testRateLimiterGlobal(): Promise<Record<string, HealthCheck[]>> {
			if (env['RATE_LIMITER_GLOBAL_ENABLED'] !== true) {
				return {};
			}

			const checks: Record<string, HealthCheck[]> = {
				'rateLimiterGlobal:responseTime': [
					{
						status: 'ok',
						componentType: 'ratelimiter',
						observedValue: 0,
						observedUnit: 'ms',
						threshold: env['RATE_LIMITER_GLOBAL_HEALTHCHECK_THRESHOLD']
							? +env['RATE_LIMITER_GLOBAL_HEALTHCHECK_THRESHOLD']
							: 150,
					},
				],
			};

			const startTime = performance.now();

			try {
				await rateLimiterGlobal.consume(`health-${checkID}`, 1);
				await rateLimiterGlobal.delete(`health-${checkID}`);
			} catch (err: any) {
				checks['rateLimiterGlobal:responseTime']![0]!.status = 'error';
				checks['rateLimiterGlobal:responseTime']![0]!.output = err;
			} finally {
				const endTime = performance.now();
				checks['rateLimiterGlobal:responseTime']![0]!.observedValue = +(endTime - startTime).toFixed(3);

				if (
					checks['rateLimiterGlobal:responseTime']![0]!.observedValue >
						checks['rateLimiterGlobal:responseTime']![0]!.threshold! &&
					checks['rateLimiterGlobal:responseTime']![0]!.status !== 'error'
				) {
					checks['rateLimiterGlobal:responseTime']![0]!.status = 'warn';
				}
			}

			return checks;
		}

		async function testStorage(): Promise<Record<string, HealthCheck[]>> {
			const storage = await getStorage();

			const checks: Record<string, HealthCheck[]> = {};

			for (const location of env['STORAGE_LOCATIONS']) {
				const disk = storage.location(location);

				const envThresholdKey
					= `STORAGE_${location.toUpperCase()}_HEALTHCHECK_THRESHOLD` as const;

				checks[`storage:${location}:responseTime`] = [
					{
						status: 'ok',
						componentType: 'objectstore',
						observedValue: 0,
						observedUnit: 'ms',
						threshold: env[envThresholdKey] || 750,
					},
				];

				const startTime = performance.now();

				try {
					await disk.write(`health-${checkID}`, Readable.from(['check']));
					const fileStream = await disk.read(`health-${checkID}`);

					fileStream.on('data', async () => {
						try {
							fileStream.destroy();
							await disk.delete(`health-${checkID}`);
						} catch (error) {
							logger.error(error);
						}
					});
				} catch (err: any) {
					checks[`storage:${location}:responseTime`]![0]!.status = 'error';
					checks[`storage:${location}:responseTime`]![0]!.output = err;
				} finally {
					const endTime = performance.now();
					checks[`storage:${location}:responseTime`]![0]!.observedValue = +(endTime - startTime).toFixed(3);

					if (
						Number(checks[`storage:${location}:responseTime`]![0]!.observedValue!) >
							checks[`storage:${location}:responseTime`]![0]!.threshold! &&
						checks[`storage:${location}:responseTime`]![0]!.status !== 'error'
					) {
						checks[`storage:${location}:responseTime`]![0]!.status = 'warn';
					}
				}
			}

			return checks;
		}

		async function testEmail(): Promise<Record<string, HealthCheck[]>> {
			const checks: Record<string, HealthCheck[]> = {
				'email:connection': [
					{
						status: 'ok',
						componentType: 'email',
					},
				],
			};

			const mailer = getMailer();

			try {
				await mailer.verify();
			} catch (err: any) {
				checks['email:connection']![0]!.status = 'error';
				checks['email:connection']![0]!.output = err;
			}

			return checks;
		}
	}
}
