import type { RestCommand } from '@directus/sdk';
import type { Knex } from 'knex';
import type { Logger } from 'pino';
import type { Accountability } from '../accountability.js';
import type { ScopedCacheExtensionHandle } from '../read-meta.js';
import type { ExtensionsServices } from '../services.js';
import type { SchemaOverview } from '../schema.js';

export type ApiExtensionContext = {
	services: ExtensionsServices;
	database: Knex;
	env: Record<string, any>;
	logger: Logger;
	getSchema: (options?: { database?: Knex; bypassCache?: boolean }, attempt?: number) => Promise<SchemaOverview>;
	scopedCache: ScopedCacheExtensionHandle;
	createServicesSdk: <Schema = any>(
		options: ServicesSdkOptions,
	) => ServicesSdk<Schema>;
};

/**
 * `knex` is the caller's: a transaction makes the commands land all or nothing,
 * none runs each command on the default connection, committed on its own.
 * `accountability: null` runs them as the services do with it: with no
 * permission check.
 */
export type ServicesSdkOptions = {
	schema: SchemaOverview;
	accountability: Accountability | null;
	knex?: Knex;
};

/**
 * Runs `@directus/sdk` REST commands on the items routes through the services,
 * resolving to the `data` REST answers for the same command, `null` where REST
 * answers 204. A refusal rejects with the services' DirectusError, not the sdk
 * client's `{ errors, response }`.
 */
export type ServicesSdk<Schema = any> = {
	request: <Output>(command: RestCommand<Output, Schema>) => Promise<Output>;
};
