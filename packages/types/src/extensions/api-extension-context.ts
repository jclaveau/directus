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
	createServicesSdk: (options: ServicesSdkOptions) => ServicesSdk;
};

/**
 * What a `@directus/sdk` REST command returns when called: `readItems(...)()`.
 */
export type ServicesSdkCommand = () => {
	path: string;
	method?: string;
	params?: Record<string, any>;
	body?: unknown;
};

/**
 * `knex` is the caller's: a transaction makes the commands land all or nothing,
 * none runs each command on the default connection, committed on its own.
 */
export type ServicesSdkOptions = {
	schema: SchemaOverview;
	accountability: Accountability | null;
	knex?: Knex;
};

/**
 * Runs `@directus/sdk` REST commands through the services, resolving to the
 * `data` REST answers for the same command, `null` where REST answers 204.
 */
export type ServicesSdk = {
	request: <Output = any>(command: ServicesSdkCommand) => Promise<Output>;
};
