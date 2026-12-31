import { defineEnv } from '@directus/extensions/scalabus';
import { afterEach, expect, test, vi } from 'vitest';

// The bundles declaring their entries in code: what a load reads off their
// imported api and what it bundles for the app.

const mocks = vi.hoisted(() => {
	return {
		env: {
			SERVE_APP: true,
			TEMP_PATH: '/tmp/directus-test',
			EXTENSIONS_SANDBOX_MEMORY: 128,
			EXTENSIONS_SANDBOX_TIMEOUT: 10000,
		} as Record<string, unknown>,
		rawEnvVarValues: {} as Record<string, unknown>,
		logger: {
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			debug: vi.fn(),
			trace: vi.fn(),
		},
		bus: { subscribe: vi.fn(), publish: vi.fn(), unsubscribe: vi.fn() },
		flows: { addOperation: vi.fn(), removeOperation: vi.fn() },
		extensions: {
			registry: new Map(),
			module: new Map(),
		} as Record<string, Map<string, unknown>>,
		settings: [] as unknown[],
		importCodeBundles: vi.fn(),
		runMigrations: vi.fn(),
		outstandingMigrations: vi.fn(async (): Promise<string[]> => []),
		pathExists: vi.fn<(target: string) => Promise<boolean>>(async () => {
			return true;
		}),
		writeFile: vi.fn(),
		generateEntrypoint: vi.fn(() => 'entry-code'),
		deleteMany: vi.fn(),
		createMany: vi.fn(),
		rename: vi.fn(),
		mkdir: vi.fn(),
		rollup: vi.fn(async () => {
			const output = [
				{
					type: 'chunk',
					fileName: 'index.js',
					code: 'entry __DIRECTUS_APP_CHUNK_HASH__',
					isEntry: true,
				},
				{ type: 'asset' },
				{
					type: 'chunk',
					fileName: 'a-chunk.js',
					code: 'chunk',
					isEntry: false,
				},
			];

			return {
				// Writes the chunks as generated, as the bundler writes them to disk.
				write: async () => {
					await mocks.writeFile(
						'/tmp/directus-test/app-extensions/index.js',
						'entry __DIRECTUS_APP_CHUNK_HASH__',
					);

					await mocks.writeFile(
						'/tmp/directus-test/app-extensions/a-chunk.js',
						'chunk',
					);

					return { output };
				},
				generate: async () => ({ output }),
				close: async () => undefined,
			};
		}),
	};
});

vi.mock('@directus/env', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('@directus/env')>()),
		useEnv: () => mocks.env,
		useEnvVarRawValues: () => mocks.rawEnvVarValues,
	};
});

vi.mock('../logger/index.js', () => ({ useLogger: () => mocks.logger }));
vi.mock('../bus/index.js', () => ({ useBus: () => mocks.bus }));
vi.mock('../flows.js', () => ({ getFlowManager: () => mocks.flows }));
vi.mock('../utils/get-schema.js', () => ({ getSchema: vi.fn() }));
vi.mock('./lib/sync-extensions.js', () => ({ syncExtensions: vi.fn() }));
vi.mock('rollup', () => ({ rollup: mocks.rollup }));

vi.mock('../database/index.js', () => {
	return {
		default: () => ({}),
		outstandingMigrations: mocks.outstandingMigrations,
	};
});

vi.mock('../database/migrations/run.js', () => {
	return { default: mocks.runMigrations };
});

vi.mock('../services/index.js', () => {
	return {
		ItemsService: class {
			deleteMany = mocks.deleteMany;
			createMany = mocks.createMany;
		},
	};
});

vi.mock('./lib/get-extensions.js', () => {
	return { getExtensions: async () => mocks.extensions };
});

vi.mock('./lib/get-extensions-settings.js', () => {
	return { getExtensionsSettings: async () => mocks.settings };
});

vi.mock('./lib/get-shared-deps-mapping.js', () => {
	return { getSharedDepsMapping: async () => ({}) };
});

vi.mock('./lib/installation/index.js', () => {
	return { getInstallationManager: () => ({}) };
});

vi.mock('./lib/import-code-bundles.js', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('./lib/import-code-bundles.js')>()),
		importCodeBundles: mocks.importCodeBundles,
	};
});

vi.mock('@directus/extensions/node', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('@directus/extensions/node')>()),
		generateExtensionsEntrypoint: mocks.generateEntrypoint,
	};
});

vi.mock('fs-extra', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('fs-extra')>()),
		pathExists: mocks.pathExists,
	};
});

// The internal operations are read off disk and imported by a computed
// specifier, which the test runner cannot resolve.
vi.mock('node:fs/promises', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('node:fs/promises')>()),
		readdir: async () => [],
		writeFile: mocks.writeFile,
		rename: mocks.rename,
		mkdir: mocks.mkdir,
	};
});

// The kit's real module reaches the services and the mailer
vi.mock('../auth/protocol-kit.js', () => {
	return { authProtocolKit: { kitMarker: 'protocol-kit' } };
});

const { ExtensionManager } = await import('./manager.js');
const { findAuthProviderPreset } = await import('../auth/provider-presets.js');
const { findAuthProtocol } = await import('../auth/protocol-registry.js');

afterEach(() => {
	vi.resetAllMocks();
	vi.restoreAllMocks();

	// The manager holds this object: a test's declared variables are taken out
	// rather than the object replaced, so the next test starts from the base.
	for (const envVarName of Object.keys(mocks.env)) {
		Reflect.deleteProperty(mocks.env, envVarName);
	}

	Object.assign(mocks.env, {
		SERVE_APP: true,
		TEMP_PATH: '/tmp/directus-test',
		EXTENSIONS_SANDBOX_MEMORY: 128,
		EXTENSIONS_SANDBOX_TIMEOUT: 10000,
	});
});

test('registers the entries of a code bundle from its api', async () => {
	const hookConfig = vi.fn();
	const notifyHandler = vi.fn();
	const migrationConfig = { phase: 'before-schema' };

	mocks.extensions = {
		module: new Map([
			[
				'orders',
				{
					type: 'bundle',
					name: 'orders',
					path: '/extensions/orders',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
			[
				'jobs',
				{
					type: 'bundle',
					name: 'jobs',
					path: '/extensions/jobs',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'orders-id',
			source: 'module',
			folder: 'orders',
			bundle: null,
			enabled: true,
		},
		{
			id: 'jobs-id',
			source: 'module',
			folder: 'jobs',
			bundle: null,
			enabled: true,
		},
		{
			id: 'audit-id',
			source: 'module',
			folder: 'audit',
			bundle: 'orders-id',
			enabled: true,
		},
		{
			id: 'notify-id',
			source: 'module',
			folder: 'notify',
			bundle: 'orders-id',
			enabled: true,
		},
	];

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'orders',
				name: 'orders',
				apiPath: '/extensions/orders/api.js',
				entries: [
					{ type: 'hook', name: 'audit', config: hookConfig },
					{
						type: 'operation',
						name: 'notify',
						config: { id: 'notify', handler: notifyHandler },
					},
					{ type: 'hook', name: 'disabled-hook', config: hookConfig },
					{
						type: 'migration',
						name: '20260212A-add-orders',
						config: migrationConfig,
					},
				],
			},
		],
		failures: [{ name: 'broken', error: new Error('broken bundle') }],
	});

	mocks.pathExists.mockImplementation(async (target: string) => {
		return target === '/extensions/orders/app.js';
	});

	const manager = new ExtensionManager();

	await manager.initialize({ schedule: false, watch: false });

	expect(mocks.importCodeBundles).toHaveBeenCalledWith(
		{ module: mocks.extensions['module'], registry: mocks.extensions['registry'] },
		{ fresh: false },
	);

	expect(mocks.logger.warn).toHaveBeenCalledWith('Couldn\'t import bundle "broken"');
	expect(mocks.logger.warn).toHaveBeenCalledWith(new Error('broken bundle'));

	expect(hookConfig).toHaveBeenCalledTimes(1);
	expect(mocks.flows.addOperation).toHaveBeenCalledWith('notify', notifyHandler);

	expect(manager.getExtension('module', 'orders')).toEqual({
		type: 'bundle',
		name: 'orders',
		path: '/extensions/orders',
		entrypoint: { app: 'app.js', api: 'api.js' },
		entriesFrom: 'code',
		entries: [
			{ type: 'hook', name: 'audit' },
			{ type: 'operation', name: 'notify' },
			{ type: 'hook', name: 'disabled-hook' },
		],
	});

	expect(manager.migrationEntries()).toEqual([
		{ bundle: 'orders', name: '20260212A-add-orders', config: migrationConfig },
	]);

	expect(mocks.generateEntrypoint).toHaveBeenCalledWith(
		{
			module: new Map([['orders', mocks.extensions['module']!.get('orders')]]),
			registry: new Map(),
		},
		mocks.settings,
	);

	expect(mocks.writeFile.mock.calls).toEqual([
		[
			`/tmp/directus-test/app-extensions/a-chunk.js.${process.pid}.tmp`,
			'chunk',
		],
		[
			`/tmp/directus-test/app-extensions/index.js.${process.pid}.tmp`,
			'entry e557227bf7f12218ffdbc95aad3a2496b1e5587464f3577e61c797db30a29ad8',
		],
	]);

	expect(mocks.rename.mock.calls).toEqual([
		[
			`/tmp/directus-test/app-extensions/a-chunk.js.${process.pid}.tmp`,
			'/tmp/directus-test/app-extensions/a-chunk.js',
		],
		[
			`/tmp/directus-test/app-extensions/index.js.${process.pid}.tmp`,
			'/tmp/directus-test/app-extensions/index.js',
		],
	]);

	expect(manager.getAppChunkHash()).toBe(
		'e557227bf7f12218ffdbc95aad3a2496b1e5587464f3577e61c797db30a29ad8',
	);
});

test('runs the before-schema migrations on a migrating reload', async () => {
	const beforeConfig = { phase: 'before-schema' };
	const afterConfig = { phase: 'after-schema' };

	mocks.extensions = {
		module: new Map([
			[
				'orders',
				{
					type: 'bundle',
					name: 'orders',
					path: '/extensions/orders',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [];

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'orders',
				name: 'orders',
				apiPath: '/extensions/orders/api.js',
				entries: [
					{ type: 'migration', name: '20260212A-add-orders', config: beforeConfig },
					{ type: 'migration', name: '20260212B-fill-orders', config: afterConfig },
				],
			},
		],
		failures: [],
	});

	mocks.outstandingMigrations.mockResolvedValue([
		'20250101A-core',
		'orders:20260212B-fill-orders',
	]);

	const manager = new ExtensionManager();

	await manager.initialize({ schedule: false, watch: false });

	expect(mocks.runMigrations).not.toHaveBeenCalled();

	await manager.reload({ migrate: true });

	expect(mocks.runMigrations).toHaveBeenCalledWith({}, 'latest', true, {
		extensionMigrations: [
			{ bundle: 'orders', name: '20260212A-add-orders', config: beforeConfig },
			{ bundle: 'orders', name: '20260212B-fill-orders', config: afterConfig },
		],
		phase: 'before-schema',
	});

	expect(mocks.outstandingMigrations).toHaveBeenCalledWith([
		{ bundle: 'orders', name: '20260212B-fill-orders', config: afterConfig },
	]);

	expect(mocks.logger.warn).toHaveBeenCalledWith(
		'Migrations waiting on a schema snapshot: orders:20260212B-fill-orders;'
			+ ' run "directus database migrate:latest --snapshot <path>"',
	);
});

test('casts the variables a code bundle declares, and warns of a typo', async () => {
	const hookConfig = vi.fn();

	mocks.extensions = {
		module: new Map([
			[
				'subscriptions',
				{
					type: 'bundle',
					name: 'subscriptions',
					path: '/extensions/subscriptions',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'subscriptions-id',
			source: 'module',
			folder: 'subscriptions',
			bundle: null,
			enabled: true,
		},
		{
			id: 'trials-id',
			source: 'module',
			folder: 'trials',
			bundle: 'subscriptions-id',
			enabled: true,
		},
	];

	mocks.rawEnvVarValues = {
		SUBSCRIPTIONS_CODE: '0123',
		SUBSCRIPTIONS_TRIAL_DAY: '3',
	};

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'subscriptions',
				name: 'subscriptions',
				apiPath: '/extensions/subscriptions/api.js',
				entries: [
					{
						type: 'hook',
						name: 'trials',
						config: hookConfig,
						env: {
							prefix: 'SUBSCRIPTIONS_',
							vars: {
								SUBSCRIPTIONS_CODE: { type: 'string' },
								SUBSCRIPTIONS_TRIAL_DAYS: { type: 'number', default: 14 },
							},
						},
					},
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	await new ExtensionManager().initialize({ schedule: false, watch: false });

	expect(mocks.env).toEqual({
		SERVE_APP: true,
		TEMP_PATH: '/tmp/directus-test',
		EXTENSIONS_SANDBOX_MEMORY: 128,
		EXTENSIONS_SANDBOX_TIMEOUT: 10000,
		SUBSCRIPTIONS_CODE: '0123',
		SUBSCRIPTIONS_TRIAL_DAYS: 14,
	});

	expect(hookConfig).toHaveBeenCalledTimes(1);

	expect(mocks.logger.warn).toHaveBeenCalledWith(
		'"SUBSCRIPTIONS_TRIAL_DAY" is set but nothing declares it.',
	);
});

test('fails the boot on a variable a code bundle misdeclares', async () => {
	const exitSpy = vi.spyOn(process, 'exit')
		// process.exit returns never: the stub returns so the test goes on.
		.mockImplementation(() => undefined as never);

	const hookConfig = vi.fn();

	mocks.extensions = {
		module: new Map([
			[
				'billing',
				{
					type: 'bundle',
					name: 'billing',
					path: '/extensions/billing',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'billing-id',
			source: 'module',
			folder: 'billing',
			bundle: null,
			enabled: true,
		},
		{
			id: 'invoices-id',
			source: 'module',
			folder: 'invoices',
			bundle: 'billing-id',
			enabled: true,
		},
	];

	mocks.rawEnvVarValues = { BILLING_PORT: 'abc' };

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'billing',
				name: 'billing',
				apiPath: '/extensions/billing/api.js',
				entries: [
					{
						type: 'hook',
						name: 'invoices',
						config: hookConfig,
						env: {
							prefix: 'BILLING_',
							vars: { BILLING_PORT: { type: 'number' } },
						},
					},
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	await new ExtensionManager().initialize({ schedule: false, watch: false });

	expect(mocks.logger.error).toHaveBeenCalledWith(new Error(
		'Extension "billing": "BILLING_PORT" is "abc", which is not a number.',
	));

	expect(exitSpy).toHaveBeenCalledWith(1);
	expect(hookConfig).not.toHaveBeenCalled();
});

test('fails the boot on a variable without a default left unset', async () => {
	const exitSpy = vi.spyOn(process, 'exit')
		// process.exit returns never: the stub returns so the test goes on.
		.mockImplementation(() => undefined as never);

	const hookConfig = vi.fn();

	mocks.extensions = {
		module: new Map([
			[
				'billing',
				{
					type: 'bundle',
					name: 'billing',
					path: '/extensions/billing',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'billing-id',
			source: 'module',
			folder: 'billing',
			bundle: null,
			enabled: true,
		},
		{
			id: 'invoices-id',
			source: 'module',
			folder: 'invoices',
			bundle: 'billing-id',
			enabled: true,
		},
	];

	mocks.rawEnvVarValues = {};

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'billing',
				name: 'billing',
				apiPath: '/extensions/billing/api.js',
				entries: [
					{
						type: 'hook',
						name: 'invoices',
						config: hookConfig,
						env: {
							prefix: 'BILLING_',
							vars: { BILLING_PORT: { type: 'number' } },
						},
					},
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	await new ExtensionManager().initialize({ schedule: false, watch: false });

	expect(mocks.logger.error).toHaveBeenCalledWith(new Error(
		'Extension "billing": "BILLING_PORT" is not set.',
	));

	expect(exitSpy).toHaveBeenCalledWith(1);
	expect(hookConfig).not.toHaveBeenCalled();
});

test('lets a code bundle declare a name under a core prefix', async () => {
	const exitSpy = vi.spyOn(process, 'exit')
		// process.exit returns never: the stub returns so the test goes on.
		.mockImplementation(() => undefined as never);

	const hookConfig = vi.fn();

	mocks.extensions = {
		module: new Map([
			[
				'maintenance',
				{
					type: 'bundle',
					name: 'maintenance',
					path: '/extensions/maintenance',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'maintenance-id',
			source: 'module',
			folder: 'maintenance',
			bundle: null,
			enabled: true,
		},
		{
			id: 'vacuum-id',
			source: 'module',
			folder: 'vacuum',
			bundle: 'maintenance-id',
			enabled: true,
		},
	];

	mocks.rawEnvVarValues = { DB_VACUUM_CRON_FREQUENCY: '0 6 * * *' };

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'maintenance',
				name: 'maintenance',
				apiPath: '/extensions/maintenance/api.js',
				entries: [
					{
						type: 'hook',
						name: 'vacuum',
						config: hookConfig,
						env: {
							prefix: 'DB_VACUUM_',
							vars: { DB_VACUUM_CRON_FREQUENCY: { type: 'string' } },
						},
					},
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	await new ExtensionManager().initialize({ schedule: false, watch: false });

	expect(mocks.env).toEqual({
		SERVE_APP: true,
		TEMP_PATH: '/tmp/directus-test',
		EXTENSIONS_SANDBOX_MEMORY: 128,
		EXTENSIONS_SANDBOX_TIMEOUT: 10000,
		DB_VACUUM_CRON_FREQUENCY: '0 6 * * *',
	});

	expect(hookConfig).toHaveBeenCalledTimes(1);
	expect(exitSpy).not.toHaveBeenCalled();
});

test('fails the boot on a name under a core prefix nothing declares', async () => {
	const exitSpy = vi.spyOn(process, 'exit')
		// process.exit returns never: the stub returns so the test goes on.
		.mockImplementation(() => undefined as never);

	mocks.extensions = { module: new Map(), registry: new Map() };
	mocks.settings = [];
	mocks.rawEnvVarValues = { DB_HOTS: 'localhost' };
	mocks.importCodeBundles.mockResolvedValue({ codeBundles: [], failures: [] });
	mocks.pathExists.mockResolvedValue(false);

	await new ExtensionManager().initialize({ schedule: false, watch: false });

	expect(mocks.logger.error).toHaveBeenCalledWith(new Error(
		'"DB_HOTS" is under the core prefix "DB_",'
			+ ' but core declares no such variable.',
	));

	expect(exitSpy).toHaveBeenCalledWith(1);
});

test('boots a defineEnv prefix of several words under a core one', async () => {
	const exitSpy = vi.spyOn(process, 'exit')
		// process.exit returns never: the stub returns so the test goes on.
		.mockImplementation(() => undefined as never);

	mocks.extensions = {
		module: new Map([
			[
				'maintenance',
				{
					type: 'bundle',
					name: 'maintenance',
					path: '/extensions/maintenance',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'maintenance-id',
			source: 'module',
			folder: 'maintenance',
			bundle: null,
			enabled: true,
		},
		{
			id: 'vacuum-id',
			source: 'module',
			folder: 'vacuum',
			bundle: 'maintenance-id',
			enabled: true,
		},
	];

	mocks.rawEnvVarValues = {
		DB_VACUUM_CRON_FREQUENCY: '0 6 * * *',
		DB_HOTS: 'localhost',
	};

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'maintenance',
				name: 'maintenance',
				apiPath: '/extensions/maintenance/api.js',
				entries: [
					defineEnv({
						prefix: 'DB_VACUUM_',
						vars: { DB_VACUUM_CRON_FREQUENCY: { type: 'string' } },
					}).defineHook('vacuum', vi.fn()),
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	await new ExtensionManager().initialize({ schedule: false, watch: false });

	expect(mocks.env).toEqual({
		SERVE_APP: true,
		TEMP_PATH: '/tmp/directus-test',
		EXTENSIONS_SANDBOX_MEMORY: 128,
		EXTENSIONS_SANDBOX_TIMEOUT: 10000,
		DB_VACUUM_CRON_FREQUENCY: '0 6 * * *',
	});

	expect(mocks.logger.error).toHaveBeenCalledWith(new Error(
		'"DB_HOTS" is under the core prefix "DB_",'
			+ ' but core declares no such variable.',
	));

	expect(exitSpy).toHaveBeenCalledWith(1);
});

test('fails the boot on a typo under a core and an extension prefix', async () => {
	const exitSpy = vi.spyOn(process, 'exit')
		// process.exit returns never: the stub returns so the test goes on.
		.mockImplementation(() => undefined as never);

	mocks.extensions = {
		module: new Map([
			[
				'maintenance',
				{
					type: 'bundle',
					name: 'maintenance',
					path: '/extensions/maintenance',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'maintenance-id',
			source: 'module',
			folder: 'maintenance',
			bundle: null,
			enabled: true,
		},
		{
			id: 'vacuum-id',
			source: 'module',
			folder: 'vacuum',
			bundle: 'maintenance-id',
			enabled: true,
		},
	];

	mocks.rawEnvVarValues = {
		DB_VACUUM_CRON_FREQUENCY: '0 6 * * *',
		DB_VACUUM_CRON_FREQUNCY: '0 6 * * *',
	};

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'maintenance',
				name: 'maintenance',
				apiPath: '/extensions/maintenance/api.js',
				entries: [
					defineEnv({
						prefix: 'DB_VACUUM_',
						vars: { DB_VACUUM_CRON_FREQUENCY: { type: 'string' } },
					}).defineHook('vacuum', vi.fn()),
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	await new ExtensionManager().initialize({ schedule: false, watch: false });

	expect(mocks.logger.error).toHaveBeenCalledWith(new Error([
		'"DB_VACUUM_CRON_FREQUNCY" is under the core prefix "DB_",'
		+ ' but core declares no such variable.',
		'"DB_VACUUM_CRON_FREQUNCY" is under the prefix "DB_VACUUM_" of the'
		+ ' extension "maintenance", which declares no such variable.',
	].join('\n')));

	expect(exitSpy).toHaveBeenCalledWith(1);
});

test('names every extension declaring the prefix a typo is under', async () => {
	const exitSpy = vi.spyOn(process, 'exit')
		// process.exit returns never: the stub returns so the test goes on.
		.mockImplementation(() => undefined as never);

	mocks.extensions = {
		module: new Map([
			[
				'alpha',
				{
					type: 'bundle',
					name: 'alpha',
					path: '/extensions/alpha',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
			[
				'beta',
				{
					type: 'bundle',
					name: 'beta',
					path: '/extensions/beta',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'alpha-id',
			source: 'module',
			folder: 'alpha',
			bundle: null,
			enabled: true,
		},
		{
			id: 'alpha-hook-id',
			source: 'module',
			folder: 'alpha-hook',
			bundle: 'alpha-id',
			enabled: true,
		},
		{
			id: 'beta-id',
			source: 'module',
			folder: 'beta',
			bundle: null,
			enabled: true,
		},
		{
			id: 'beta-hook-id',
			source: 'module',
			folder: 'beta-hook',
			bundle: 'beta-id',
			enabled: true,
		},
	];

	mocks.rawEnvVarValues = {
		DB_REPLICA_HOST: 'localhost',
		DB_REPLICA_PORT: '5432',
		DB_REPLICA_TYP: 'pg',
	};

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'alpha',
				name: 'alpha',
				apiPath: '/extensions/alpha/api.js',
				entries: [
					defineEnv({
						prefix: 'DB_REPLICA_',
						vars: { DB_REPLICA_HOST: { type: 'string' } },
					}).defineHook('alpha-hook', vi.fn()),
				],
			},
			{
				source: 'module',
				folder: 'beta',
				name: 'beta',
				apiPath: '/extensions/beta/api.js',
				entries: [
					defineEnv({
						prefix: 'DB_REPLICA_',
						vars: { DB_REPLICA_PORT: { type: 'number' } },
					}).defineHook('beta-hook', vi.fn()),
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	await new ExtensionManager().initialize({ schedule: false, watch: false });

	expect(mocks.logger.error).toHaveBeenCalledWith(new Error([
		'"DB_REPLICA_TYP" is under the core prefix "DB_",'
		+ ' but core declares no such variable.',
		'"DB_REPLICA_TYP" is under the prefix "DB_REPLICA_" of the'
		+ ' extension "alpha", which declares no such variable.',
		'"DB_REPLICA_TYP" is under the prefix "DB_REPLICA_" of the'
		+ ' extension "beta", which declares no such variable.',
	].join('\n')));

	expect(exitSpy).toHaveBeenCalledWith(1);
});

test('gives core its guess back on a reload without the bundle', async () => {
	mocks.extensions = {
		module: new Map([
			[
				'subscriptions',
				{
					type: 'bundle',
					name: 'subscriptions',
					path: '/extensions/subscriptions',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'subscriptions-id',
			source: 'module',
			folder: 'subscriptions',
			bundle: null,
			enabled: true,
		},
		{
			id: 'trials-id',
			source: 'module',
			folder: 'trials',
			bundle: 'subscriptions-id',
			enabled: true,
		},
	];

	mocks.rawEnvVarValues = { SUBSCRIPTIONS_CODE: '123' };

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'subscriptions',
				name: 'subscriptions',
				apiPath: '/extensions/subscriptions/api.js',
				entries: [
					{
						type: 'hook',
						name: 'trials',
						config: vi.fn(),
						env: {
							prefix: 'SUBSCRIPTIONS_',
							vars: {
								SUBSCRIPTIONS_CODE: { type: 'string' },
								SUBSCRIPTIONS_TRIAL_DAYS: { type: 'number', default: 14 },
							},
						},
					},
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	const manager = new ExtensionManager();

	await manager.initialize({ schedule: false, watch: false });

	mocks.extensions = { module: new Map(), registry: new Map() };
	mocks.settings = [];

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [],
		failures: [],
	});

	await manager.reload();

	expect(mocks.env).toEqual({
		SERVE_APP: true,
		TEMP_PATH: '/tmp/directus-test',
		EXTENSIONS_SANDBOX_MEMORY: 128,
		EXTENSIONS_SANDBOX_TIMEOUT: 10000,
		SUBSCRIPTIONS_CODE: 123,
	});
});

test('registers the presets of a code bundle until a reload drops it', async () => {
	mocks.extensions = {
		module: new Map([
			[
				'auth-provider-presets',
				{
					type: 'bundle',
					name: 'auth-provider-presets',
					path: '/extensions/auth-provider-presets',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'presets-id',
			source: 'module',
			folder: 'auth-provider-presets',
			bundle: null,
			enabled: true,
		},
	];

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'auth-provider-presets',
				name: 'auth-provider-presets',
				apiPath: '/extensions/auth-provider-presets/api.js',
				entries: [
					{
						type: 'auth-provider-preset',
						name: 'google',
						config: { PROTOCOL: 'openid' },
					},
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	const manager = new ExtensionManager();

	await manager.initialize({ schedule: false, watch: false });

	expect(findAuthProviderPreset('google')).toEqual({ PROTOCOL: 'openid' });

	expect(manager.getExtension('module', 'auth-provider-presets')).toEqual({
		type: 'bundle',
		name: 'auth-provider-presets',
		path: '/extensions/auth-provider-presets',
		entrypoint: { app: 'app.js', api: 'api.js' },
		entriesFrom: 'code',
		entries: [],
	});

	mocks.extensions = { module: new Map(), registry: new Map() };
	mocks.settings = [];

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [],
		failures: [],
	});

	await manager.reload();

	expect(findAuthProviderPreset('google')).toBe(undefined);
});

// Point 50 A: the protocol's factory gets core's kit as `auth`
test('registers the protocol of a code bundle until a reload drops it', async () => {
	const protocolConfig = { protocolClass: vi.fn(), createRouter: vi.fn() };
	const protocolFactory = vi.fn().mockReturnValue(protocolConfig);

	mocks.extensions = {
		module: new Map([
			[
				'auth-protocol-corp',
				{
					type: 'bundle',
					name: 'auth-protocol-corp',
					path: '/extensions/auth-protocol-corp',
					entrypoint: { app: 'app.js', api: 'api.js' },
					entriesFrom: 'code',
					entries: [],
				},
			],
		]),
		registry: new Map(),
	};

	mocks.settings = [
		{
			id: 'protocol-id',
			source: 'module',
			folder: 'auth-protocol-corp',
			bundle: null,
			enabled: true,
		},
	];

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [
			{
				source: 'module',
				folder: 'auth-protocol-corp',
				name: 'auth-protocol-corp',
				apiPath: '/extensions/auth-protocol-corp/api.js',
				entries: [
					{
						type: 'auth-protocol',
						name: 'corp',
						config: protocolFactory,
					},
				],
			},
		],
		failures: [],
	});

	mocks.pathExists.mockResolvedValue(false);

	const manager = new ExtensionManager();

	await manager.initialize({ schedule: false, watch: false });

	expect(findAuthProtocol('corp')).toBe(protocolConfig);

	expect(manager.getExtension('module', 'auth-protocol-corp')).toEqual({
		type: 'bundle',
		name: 'auth-protocol-corp',
		path: '/extensions/auth-protocol-corp',
		entrypoint: { app: 'app.js', api: 'api.js' },
		entriesFrom: 'code',
		entries: [],
	});

	expect(protocolFactory).toHaveBeenCalledWith(expect.objectContaining({
		auth: { kitMarker: 'protocol-kit' },
	}));

	mocks.extensions = { module: new Map(), registry: new Map() };
	mocks.settings = [];

	mocks.importCodeBundles.mockResolvedValue({
		codeBundles: [],
		failures: [],
	});

	await manager.reload();

	expect(findAuthProtocol('corp')).toBe(undefined);
});
