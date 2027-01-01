import { useEnv } from '@directus/env';
import {
	ForbiddenError,
	InvalidPayloadError,
	LimitExceededError,
	ServiceUnavailableError,
	UnprocessableContentError,
} from '@directus/errors';
import { describe as describeExtension } from '@directus/extensions-registry';
import { SchemaBuilder } from '@directus/schema-builder';
import { oneLine } from '@directus/utils';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import emitter from '../emitter.js';
import { getExtensionManager } from '../extensions/index.js';
import { useLogger } from '../logger/index.js';
import { isParsedFilter } from '../utils/parse-filter.js';
import { transaction } from '../utils/transaction.js';
import { ExtensionReadError, ExtensionsService } from './extensions.js';
import { ItemsService } from './items.js';

vi.mock('../database/index.js', () => {
	return {
		default: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('postgres'),
	};
});

vi.mock('@directus/env', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@directus/env')>();

	return { ...actual, useEnv: vi.fn(actual.useEnv) };
});

vi.mock('@directus/extensions-registry', () => ({ describe: vi.fn() }));
vi.mock('../extensions/index.js', () => ({ getExtensionManager: vi.fn() }));

vi.mock('../logger/index.js', () => {
	const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() };
	return { useLogger: () => logger };
});

vi.mock('../utils/transaction.js', () => {
	return {
		transaction: vi.fn((trxKnex, runInTransaction) => runInTransaction(trxKnex)),
	};
});

const schema = new SchemaBuilder()
	.collection('directus_extensions', (c) => {
		c.field('id').uuid()
.primary();
	})
	.build();

afterEach(() => {
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe('Services / Extensions / install', () => {
	it('refuses a version the registry does not list', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({ extensions: [] } as any);

		vi.mocked(describeExtension).mockResolvedValue({
			data: { type: 'interface', versions: [{ id: 'version-2', bundled: [] }] },
		} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		vi.mocked(useEnv, { partial: true }).mockReturnValueOnce({
			MARKETPLACE_REGISTRY: 'https://registry.example.com',
		});

		const installation = service.install('extension-id', 'version-1');

		await expect(installation).rejects.toThrowError(ForbiddenError);

		await expect(installation).rejects.toHaveProperty(
			'message',
			`You don't have permission to access this.`,
		);

		expect(describeExtension).toHaveBeenCalledWith('extension-id', {
			registry: 'https://registry.example.com',
		});
	});

	it('counts each bundled entry against the extensions limit', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			extensions: [{ name: 'one' }, { name: 'two' }],
		} as any);

		vi.mocked(describeExtension).mockResolvedValue({
			data: {
				type: 'bundle',
				versions: [
					{
						id: 'version-1',
						bundled: [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
					},
				],
			},
		} as any);

		const createOneSpy = vi.spyOn(ItemsService.prototype, 'createOne');

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		vi.mocked(useEnv, { partial: true })
			.mockReturnValueOnce({ EXTENSIONS_LIMIT: 4 });

		const installation = service.install('extension-id', 'version-1');

		await expect(installation).rejects.toThrowError(LimitExceededError);

		await expect(installation).rejects.toHaveProperty(
			'message',
			'Extensions limit exceeded.',
		);

		expect(createOneSpy).not.toHaveBeenCalled();
	});

	it('refuses a single extension once the limit is reached', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			extensions: [{ name: 'one' }, { name: 'two' }],
		} as any);

		vi.mocked(describeExtension).mockResolvedValue({
			data: { type: 'interface', versions: [{ id: 'version-1', bundled: [] }] },
		} as any);

		const createOneSpy = vi.spyOn(ItemsService.prototype, 'createOne');

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		vi.mocked(useEnv, { partial: true })
			.mockReturnValueOnce({ EXTENSIONS_LIMIT: 2 });

		const installation = service.install('extension-id', 'version-1');

		await expect(installation).rejects.toThrowError(LimitExceededError);

		await expect(installation).rejects.toHaveProperty(
			'message',
			'Extensions limit exceeded.',
		);

		expect(createOneSpy).not.toHaveBeenCalled();
	});

	it('records a bundle without entries as a single row', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			extensions: [],
			install: vi.fn(),
		} as any);

		vi.mocked(describeExtension).mockResolvedValue({
			data: { type: 'bundle', versions: [{ id: 'version-1', bundled: [] }] },
		} as any);

		vi.spyOn(ItemsService.prototype, 'createOne').mockResolvedValue('extension-id');
		const createManySpy = vi.spyOn(ItemsService.prototype, 'createMany');

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		vi.mocked(useEnv, { partial: true }).mockReturnValueOnce({});

		await service.install('extension-id', 'version-1');

		expect(createManySpy).not.toHaveBeenCalled();
	});

	it('records a bundle and each of its entries, then installs it', async () => {
		const installSpy = vi.fn();

		vi.mocked(getExtensionManager).mockReturnValue({
			extensions: [],
			install: installSpy,
		} as any);

		vi.mocked(describeExtension).mockResolvedValue({
			data: {
				type: 'bundle',
				versions: [
					{
						id: 'version-1',
						bundled: [{ name: 'entry-one' }, { name: 'entry-two' }],
					},
				],
			},
		} as any);

		const createOneSpy = vi
			.spyOn(ItemsService.prototype, 'createOne')
			.mockResolvedValue('extension-id');

		const createManySpy = vi
			.spyOn(ItemsService.prototype, 'createMany')
			.mockResolvedValue([]);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		vi.mocked(useEnv, { partial: true }).mockReturnValueOnce({});

		await service.install('extension-id', 'version-1');

		expect(describeExtension).toHaveBeenCalledWith('extension-id', {});

		expect(createOneSpy).toHaveBeenCalledWith({
			id: 'extension-id',
			enabled: true,
			folder: 'version-1',
			source: 'registry',
			bundle: null,
		});

		expect(createManySpy).toHaveBeenCalledWith([
			{
				enabled: true,
				folder: 'entry-one',
				source: 'registry',
				bundle: 'extension-id',
			},
			{
				enabled: true,
				folder: 'entry-two',
				source: 'registry',
				bundle: 'extension-id',
			},
		]);

		expect(installSpy).toHaveBeenCalledWith('version-1');
	});

	it('records a single extension under the limit without entries', async () => {
		const installSpy = vi.fn();

		vi.mocked(getExtensionManager).mockReturnValue({
			extensions: [{ name: 'one' }],
			install: installSpy,
		} as any);

		vi.mocked(describeExtension).mockResolvedValue({
			data: { type: 'interface', versions: [{ id: 'version-1', bundled: [] }] },
		} as any);

		const createOneSpy = vi
			.spyOn(ItemsService.prototype, 'createOne')
			.mockResolvedValue('extension-id');

		const createManySpy = vi.spyOn(ItemsService.prototype, 'createMany');

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		vi.mocked(useEnv, { partial: true })
			.mockReturnValueOnce({ EXTENSIONS_LIMIT: 4 });

		await service.install('extension-id', 'version-1');

		expect(createOneSpy).toHaveBeenCalledWith({
			id: 'extension-id',
			enabled: true,
			folder: 'version-1',
			source: 'registry',
			bundle: null,
		});

		expect(createManySpy).not.toHaveBeenCalled();
		expect(installSpy).toHaveBeenCalledWith('version-1');
	});
});

describe('Services / Extensions / uninstall', () => {
	it.each([
		[
			{ id: 'extension-id', source: 'module', bundle: null, folder: 'version-1' },
			oneLine`
				Invalid payload. Cannot uninstall extensions
				that were not installed via marketplace.
			`,
		],
		[
			{
				id: 'extension-id',
				source: 'registry',
				bundle: 'parent-id',
				folder: 'entry',
			},
			'Invalid payload. Cannot uninstall sub extensions of bundles separately.',
		],
	])('refuses %j', async (settings, message) => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);
		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue(settings);
		const deleteOneSpy = vi.spyOn(ItemsService.prototype, 'deleteOne');

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const removal = service.uninstall('extension-id');

		await expect(removal).rejects.toThrowError(InvalidPayloadError);
		await expect(removal).rejects.toHaveProperty('message', message);
		expect(deleteOneSpy).not.toHaveBeenCalled();
	});

	it('deletes the row and its entries, then removes the folder', async () => {
		const uninstallSpy = vi.fn();

		vi.mocked(getExtensionManager)
			.mockReturnValue({ uninstall: uninstallSpy } as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			source: 'registry',
			bundle: null,
			folder: 'version-1',
		});

		const deleteOneSpy = vi
			.spyOn(ItemsService.prototype, 'deleteOne')
			.mockResolvedValue('extension-id');

		const deleteByQuerySpy = vi
			.spyOn(ItemsService.prototype, 'deleteByQuery')
			.mockResolvedValue([]);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		await service.uninstall('extension-id');

		expect(deleteOneSpy).toHaveBeenCalledWith('extension-id');

		expect(deleteByQuerySpy).toHaveBeenCalledWith({
			filter: { bundle: { _eq: 'extension-id' } },
		});

		expect(uninstallSpy).toHaveBeenCalledWith('version-1');
	});

	it.each([
		[
			'../../uploads',
			oneLine`
				Invalid payload. Extension folder "../../uploads"
				must be one folder name.
			`,
		],
		[
			'version-1/nested',
			oneLine`
				Invalid payload. Extension folder "version-1/nested"
				must be one folder name.
			`,
		],
		[
			'..\\..\\uploads',
			oneLine`
				Invalid payload. Extension folder "..\\\\..\\\\uploads"
				must be one folder name.
			`,
		],
		['..', 'Invalid payload. Extension folder ".." must be one folder name.'],
		['.', 'Invalid payload. Extension folder "." must be one folder name.'],
		['', 'Invalid payload. Extension folder "" must be one folder name.'],
	])(
		'refuses the folder %j before deleting anything',
		async (storedFolder, refusalMessage) => {
			const uninstallSpy = vi.fn();

			vi.mocked(getExtensionManager)
				.mockReturnValue({ uninstall: uninstallSpy } as any);

			vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
				id: 'extension-id',
				source: 'registry',
				bundle: null,
				folder: storedFolder,
			});

			const deleteOneSpy = vi.spyOn(ItemsService.prototype, 'deleteOne');

			const service = new ExtensionsService({
				knex: knex.default({ client: MockClient }),
				schema,
			});

			const folderUninstall = service.uninstall('extension-id');

			await expect(folderUninstall)
				.rejects
				.toThrowError(InvalidPayloadError);

			await expect(folderUninstall)
				.rejects
				.toHaveProperty('message', refusalMessage);

			expect(deleteOneSpy).not.toHaveBeenCalled();
			expect(uninstallSpy).not.toHaveBeenCalled();
		},
	);
});

describe('Services / Extensions / reinstall', () => {
	it.each([
		[
			{ id: 'extension-id', source: 'module', bundle: null, folder: 'version-1' },
			oneLine`
				Invalid payload. Cannot reinstall extensions
				that were not installed via marketplace.
			`,
		],
		[
			{
				id: 'extension-id',
				source: 'registry',
				bundle: 'parent-id',
				folder: 'entry',
			},
			'Invalid payload. Cannot reinstall sub extensions of bundles separately.',
		],
	])('refuses %j', async (settings, message) => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);
		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue(settings);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const reinstallation = service.reinstall('extension-id');

		await expect(reinstallation).rejects.toThrowError(InvalidPayloadError);
		await expect(reinstallation).rejects.toHaveProperty('message', message);
		expect(describeExtension).not.toHaveBeenCalled();
	});

	it('checks the recorded version again, then installs it', async () => {
		const installSpy = vi.fn();

		vi.mocked(getExtensionManager).mockReturnValue({
			extensions: [],
			install: installSpy,
		} as any);

		vi.mocked(describeExtension).mockResolvedValue({
			data: { type: 'interface', versions: [{ id: 'version-1', bundled: [] }] },
		} as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			source: 'registry',
			bundle: null,
			folder: 'version-1',
		});

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		vi.mocked(useEnv, { partial: true }).mockReturnValueOnce({});

		await service.reinstall('extension-id');

		expect(describeExtension).toHaveBeenCalledWith('extension-id', {});
		expect(installSpy).toHaveBeenCalledWith('version-1');
	});
});

describe('Services / Extensions / readAll', () => {
	it(oneLine`
		lists the regular extensions, then the entries of a known bundle
	`, async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			getExtension: vi
				.fn()
				.mockReturnValueOnce({
					type: 'bundle',
					entries: [{ name: 'entry-one', type: 'interface' }],
				})
				.mockReturnValueOnce(undefined),
		} as any);

		vi.spyOn(ItemsService.prototype, 'readByQuery').mockResolvedValue([
			{ id: 'bundle-id', bundle: null, source: 'registry', folder: 'bundle-folder' },
			{
				id: 'entry-id',
				bundle: 'bundle-id',
				source: 'registry',
				folder: 'entry-one',
			},
			{ id: 'stale-id', bundle: 'bundle-id', source: 'registry', folder: 'removed' },
			{ id: 'orphan-id', bundle: 'missing-id', source: 'registry', folder: 'x' },
			{ id: 'module-id', bundle: null, source: 'module', folder: 'module-folder' },
		] as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		expect(await service.readAll()).toEqual([
			{
				id: 'bundle-id',
				bundle: null,
				meta: {
					id: 'bundle-id',
					bundle: null,
					source: 'registry',
					folder: 'bundle-folder',
				},
				schema: {
					type: 'bundle',
					entries: [{ name: 'entry-one', type: 'interface' }],
				},
			},
			{
				id: 'module-id',
				bundle: null,
				meta: {
					id: 'module-id',
					bundle: null,
					source: 'module',
					folder: 'module-folder',
				},
				schema: null,
			},
			{
				id: 'entry-id',
				bundle: 'bundle-id',
				meta: {
					id: 'entry-id',
					bundle: 'bundle-id',
					source: 'registry',
					folder: 'entry-one',
				},
				schema: { name: 'entry-one', type: 'interface' },
			},
		]);
	});

	it(oneLine`
		lists every entry row of a code bundle, without a schema past its api ones
	`, async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			getExtension: vi.fn().mockReturnValue({
				type: 'bundle',
				entriesFrom: 'code',
				entries: [{ type: 'hook', name: 'audit' }],
			}),
		} as any);

		vi.spyOn(ItemsService.prototype, 'readByQuery').mockResolvedValue([
			{ id: 'bundle-id', bundle: null, source: 'module', folder: 'orders' },
			{ id: 'audit-id', bundle: 'bundle-id', source: 'module', folder: 'audit' },
			{ id: 'picker-id', bundle: 'bundle-id', source: 'module', folder: 'picker' },
		] as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		expect(await service.readAll()).toEqual([
			{
				id: 'bundle-id',
				bundle: null,
				meta: {
					id: 'bundle-id',
					bundle: null,
					source: 'module',
					folder: 'orders',
				},
				schema: {
					type: 'bundle',
					entriesFrom: 'code',
					entries: [{ type: 'hook', name: 'audit' }],
				},
			},
			{
				id: 'audit-id',
				bundle: 'bundle-id',
				meta: {
					id: 'audit-id',
					bundle: 'bundle-id',
					source: 'module',
					folder: 'audit',
				},
				schema: { type: 'hook', name: 'audit' },
			},
			{
				id: 'picker-id',
				bundle: 'bundle-id',
				meta: {
					id: 'picker-id',
					bundle: 'bundle-id',
					source: 'module',
					folder: 'picker',
				},
				schema: null,
			},
		]);
	});
});

describe('Services / Extensions / readOne', () => {
	it('answers a null schema for an extension the manager did not load', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			getExtension: vi.fn().mockReturnValue(undefined),
		} as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			bundle: null,
			source: 'module',
			folder: 'module-folder',
		});

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		expect(await service.readOne('extension-id')).toEqual({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: {
				id: 'extension-id',
				bundle: null,
				source: 'module',
				folder: 'module-folder',
			},
		});
	});
});

describe('Services / Extensions / updateOne', () => {
	it('refuses a payload without meta', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const update = service.updateOne('extension-id', {});

		await expect(update).rejects.toThrowError(InvalidPayloadError);

		await expect(update).rejects.toHaveProperty(
			'message',
			'Invalid payload. "meta" is required.',
		);
	});

	it('refuses a payload without meta before opening a transaction', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		await expect(service.updateOne('extension-id', {})).rejects.toThrowError(
			InvalidPayloadError,
		);

		expect(transaction).not.toHaveBeenCalled();
	});

	it('refuses a folder that is not one plain name', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			folder: 'version-1',
		});

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const folderUpdate = service.updateOne('extension-id', {
			meta: { folder: '../../uploads' },
		});

		await expect(folderUpdate).rejects.toThrowError(InvalidPayloadError);

		await expect(folderUpdate).rejects.toHaveProperty(
			'message',
			oneLine`
				Invalid payload. Extension folder "../../uploads"
				must be one folder name.
			`,
		);

		expect(transaction).not.toHaveBeenCalled();
	});

	it('refuses a folder that is not a string', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			folder: 'version-1',
		});

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const folderUpdate = service.updateOne('extension-id', {
			meta: { folder: null as any },
		});

		await expect(folderUpdate).rejects.toThrowError(InvalidPayloadError);

		await expect(folderUpdate).rejects.toHaveProperty(
			'message',
			'Invalid payload. Extension folder null must be one folder name.',
		);

		expect(transaction).not.toHaveBeenCalled();
	});

	it('refuses a scoped folder written over another folder', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			folder: 'version-1',
		});

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const folderUpdate = service.updateOne('extension-id', {
			meta: { folder: '@acme/chart' },
		});

		await expect(folderUpdate).rejects.toThrowError(InvalidPayloadError);

		await expect(folderUpdate).rejects.toHaveProperty(
			'message',
			oneLine`
				Invalid payload. Extension folder "@acme/chart"
				must be one folder name.
			`,
		);

		expect(transaction).not.toHaveBeenCalled();
	});

	it('refuses a folder another row of its source holds', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			folder: 'chart',
			source: 'registry',
			bundle: null,
		});

		const readByQuerySpy = vi
			.spyOn(ItemsService.prototype, 'readByQuery')
			.mockResolvedValue([{ id: 'other-id' }] as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const folderUpdate = service.updateOne('extension-id', {
			meta: { folder: 'map' },
		});

		await expect(folderUpdate).rejects.toThrowError(InvalidPayloadError);

		await expect(folderUpdate).rejects.toHaveProperty(
			'message',
			oneLine`
				Invalid payload. Extension folder "map"
				is already held by another extension.
			`,
		);

		expect(readByQuerySpy).toHaveBeenCalledWith({
			fields: ['id'],
			filter: {
				id: { _neq: 'extension-id' },
				source: { _eq: 'registry' },
				bundle: { _null: true },
				folder: { _eq: 'map' },
			},
			limit: 1,
		});

		expect(isParsedFilter(readByQuerySpy.mock.calls[0]![0].filter)).toBe(true);
		expect(transaction).not.toHaveBeenCalled();
	});

	it('writes a folder no other entry of its bundle holds', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn().mockResolvedValue(undefined),
		} as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'entry-id',
			folder: 'chart',
			source: 'registry',
			bundle: 'bundle-id',
		});

		const readByQuerySpy = vi
			.spyOn(ItemsService.prototype, 'readByQuery')
			.mockResolvedValue([] as any);

		const updateOneSpy = vi
			.spyOn(ItemsService.prototype, 'updateOne')
			.mockResolvedValue('entry-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'entry-id',
			bundle: 'bundle-id',
			schema: null,
			meta: { folder: 'map' },
		} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const folderUpdate = service.updateOne('entry-id', {
			meta: { folder: 'map' },
		});

		await expect(folderUpdate).resolves.toEqual({
			id: 'entry-id',
			bundle: 'bundle-id',
			schema: null,
			meta: { folder: 'map' },
		});

		expect(readByQuerySpy).toHaveBeenCalledWith({
			fields: ['id'],
			filter: {
				id: { _neq: 'entry-id' },
				source: { _eq: 'registry' },
				bundle: { _eq: 'bundle-id' },
				folder: { _eq: 'map' },
			},
			limit: 1,
		});

		expect(updateOneSpy).toHaveBeenCalledWith(
			'entry-id',
			{ folder: 'map' },
			{ bypassEmitAction: expect.any(Function) },
		);
	});

	it('refuses a source whose rows already hold the folder', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			folder: 'map',
			source: 'local',
			bundle: null,
		});

		const readByQuerySpy = vi
			.spyOn(ItemsService.prototype, 'readByQuery')
			.mockResolvedValue([{ id: 'other-id' }] as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const sourceUpdate = service.updateOne('extension-id', {
			meta: { source: 'registry' },
		});

		await expect(sourceUpdate).rejects.toThrowError(InvalidPayloadError);

		await expect(sourceUpdate).rejects.toHaveProperty(
			'message',
			oneLine`
				Invalid payload. Extension folder "map"
				is already held by another extension.
			`,
		);

		expect(readByQuerySpy).toHaveBeenCalledWith({
			fields: ['id'],
			filter: {
				id: { _neq: 'extension-id' },
				source: { _eq: 'registry' },
				bundle: { _null: true },
				folder: { _eq: 'map' },
			},
			limit: 1,
		});

		expect(transaction).not.toHaveBeenCalled();
	});

	it('accepts the folder its row already holds', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn().mockResolvedValue(undefined),
		} as any);

		vi.spyOn(ItemsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			folder: '@acme/chart',
		});

		const updateOneSpy = vi
			.spyOn(ItemsService.prototype, 'updateOne')
			.mockResolvedValue('extension-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: { folder: '@acme/chart' },
		} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const folderUpdate = service.updateOne('extension-id', {
			meta: { folder: '@acme/chart' },
		});

		await expect(folderUpdate).resolves.toEqual({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: { folder: '@acme/chart' },
		});

		expect(updateOneSpy).toHaveBeenCalledWith(
			'extension-id',
			{ folder: '@acme/chart' },
			{ bypassEmitAction: expect.any(Function) },
		);
	});

	it('answers only once the extensions are reloaded', async () => {
		const reloadSteps: string[] = [];

		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn(async () => {
				await new Promise((resolve) => setTimeout(resolve, 10));
				reloadSteps.push('reloaded');
			}),
			broadcastReloadNotification: vi.fn(async () => {
				reloadSteps.push('broadcast');
			}),
		} as any);

		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('extension-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: { options: null },
		} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		await service.updateOne('extension-id', { meta: { options: null } } as any);

		expect(reloadSteps).toEqual(['reloaded', 'broadcast']);
	});

	it('fires no action of a settings write that rolled back', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn().mockResolvedValue(undefined),
		} as any);

		const emitActionSpy = vi
			.spyOn(emitter, 'emitAction')
			.mockResolvedValue(undefined);

		vi.spyOn(ItemsService.prototype, 'updateOne')
			.mockImplementationOnce(async (_id, _data, opts) => {
				if (opts?.bypassEmitAction) {
					opts.bypassEmitAction({
						event: 'extensions.update',
						meta: {},
						context: {},
					} as any);
				}
				else {
					await emitter.emitAction('extensions.update', {}, {} as any);
				}

				return 'extension-id';
			});

		const readFailure = new Error('read refused');

		vi.spyOn(ExtensionsService.prototype, 'readOne')
			.mockRejectedValueOnce(readFailure);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		await expect(service.updateOne('extension-id', {
			meta: { options: null },
		} as any)).rejects.toEqual(new ExtensionReadError(readFailure));

		expect(emitActionSpy).not.toHaveBeenCalled();
	});

	it('fires the action of the settings write once it committed', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn().mockResolvedValue(undefined),
		} as any);

		const emitActionSpy = vi
			.spyOn(emitter, 'emitAction')
			.mockResolvedValue(undefined);

		vi.spyOn(ItemsService.prototype, 'updateOne')
			.mockImplementationOnce(async (_id, _data, opts) => {
				opts!.bypassEmitAction!({
					event: 'extensions.update',
					meta: { keys: ['extension-id'] },
					context: {},
				} as any);

				return 'extension-id';
			});

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValueOnce({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: { options: null },
		} as any);

		const callOrder: string[] = [];

		vi.mocked(transaction).mockImplementationOnce(async (trxKnex, handler) => {
			const handlerResult = await handler(trxKnex as any);
			callOrder.push('committed');
			return handlerResult;
		});

		emitActionSpy.mockImplementationOnce(async () => {
			callOrder.push('action');
		});

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		await service.updateOne('extension-id', { meta: { options: null } } as any);

		expect(emitActionSpy).toHaveBeenCalledExactlyOnceWith(
			'extensions.update',
			{ keys: ['extension-id'] },
			{},
		);

		expect(callOrder).toEqual(['committed', 'action']);
	});

	it('fires the action of the settings write when the reload fails', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockRejectedValue(new Error('load failed')),
			broadcastReloadNotification: vi.fn().mockResolvedValue(undefined),
		} as any);

		const emitActionSpy = vi
			.spyOn(emitter, 'emitAction')
			.mockResolvedValue(undefined);

		vi.spyOn(ItemsService.prototype, 'updateOne')
			.mockImplementationOnce(async (_id, _data, opts) => {
				opts!.bypassEmitAction!({
					event: 'extensions.update',
					meta: { keys: ['extension-id'] },
					context: {},
				} as any);

				return 'extension-id';
			});

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValueOnce({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: { options: null },
		} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		await expect(service.updateOne('extension-id', {
			meta: { options: null },
		} as any)).rejects.toBeInstanceOf(ServiceUnavailableError);

		expect(emitActionSpy).toHaveBeenCalledExactlyOnceWith(
			'extensions.update',
			{ keys: ['extension-id'] },
			{},
		);
	});

	it('answers a 503 naming the saved settings on a failed reload', async () => {
		const reloadFailure = new Error('load failed');
		const broadcastReloadNotification = vi.fn().mockResolvedValue(undefined);

		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockRejectedValue(reloadFailure),
			broadcastReloadNotification,
		} as any);

		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('extension-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: { options: null },
		} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const update = service.updateOne('extension-id', {
			meta: { options: null },
		} as any);

		await expect(update).rejects.toBeInstanceOf(ServiceUnavailableError);

		await expect(update).rejects.toHaveProperty(
			'message',
			oneLine`
				Service "extensions" is unavailable. The extension settings were saved,
				but reloading the extensions failed.
			`,
		);

		expect(broadcastReloadNotification).toHaveBeenCalledOnce();

		expect(useLogger().error).toHaveBeenCalledWith(
			reloadFailure,
			'Failed to reload the extensions after an extension update',
		);
	});

	it('answers the failed reload whatever the broadcast does', async () => {
		const reloadFailure = new Error('load failed');
		const broadcastFailure = new Error('bus down');

		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockRejectedValue(reloadFailure),
			broadcastReloadNotification: vi.fn().mockRejectedValue(broadcastFailure),
		} as any);

		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('extension-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: { options: null },
		} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const update = service.updateOne('extension-id', {
			meta: { options: null },
		} as any);

		await expect(update).rejects.toBeInstanceOf(ServiceUnavailableError);

		expect(vi.mocked(useLogger().error).mock.calls).toEqual([
			[
				reloadFailure,
				'Failed to reload the extensions after an extension update',
			],
			[
				broadcastFailure,
				'Failed to tell the other processes to reload the extensions',
			],
		]);
	});

	it('answers the saved extension when only the broadcast fails', async () => {
		const broadcastFailure = new Error('bus down');

		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn().mockRejectedValue(broadcastFailure),
		} as any);

		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('extension-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: { options: null },
		} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const update = service.updateOne('extension-id', {
			meta: { options: null },
		} as any);

		await expect(update).resolves.toEqual({
			id: 'extension-id',
			bundle: null,
			schema: null,
			meta: { options: null },
		});

		expect(useLogger().error).toHaveBeenCalledWith(
			broadcastFailure,
			'Failed to tell the other processes to reload the extensions',
		);
	});

	it('wraps a failed read-back in ExtensionReadError', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);
		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('extension-id');
		const readFailure = new Error('extension folder vanished');
		vi.spyOn(ExtensionsService.prototype, 'readOne').mockRejectedValue(readFailure);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const update = service.updateOne('extension-id', { meta: { enabled: false } });

		await expect(update).rejects.toThrowError(ExtensionReadError);
		await expect(update).rejects.toHaveProperty('originalError', readFailure);
	});

	it(oneLine`
		writes the meta of a bundle without syncing, then reloads and notifies
	`, async () => {
		const broadcastSpy = vi.fn();

		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: broadcastSpy,
		} as any);

		const updateOneSpy = vi
			.spyOn(ItemsService.prototype, 'updateOne')
			.mockResolvedValue('extension-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'extension-id',
			bundle: null,
			schema: { type: 'bundle' },
			meta: { options: { color: 'red' } },
		} as any);

		const pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
		const pgTracker = createTracker(pgDatabase);
		const service = new ExtensionsService({ knex: pgDatabase, schema });

		expect(
			await service.updateOne(
				'extension-id',
				{ meta: { options: { color: 'red' } } } as any,
			),
		).toEqual({
			id: 'extension-id',
			bundle: null,
			schema: { type: 'bundle' },
			meta: { options: { color: 'red' } },
		});

		expect(updateOneSpy).toHaveBeenCalledWith('extension-id', {
			options: { color: 'red' },
		}, { bypassEmitAction: expect.any(Function) });

		expect(pgTracker.history.all).toEqual([]);
		await vi.waitFor(() => expect(broadcastSpy).toHaveBeenCalledTimes(1));
	});

	it('sets a toggled bundle and all its entries to its status', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn(),
		} as any);

		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('bundle-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'bundle-id',
			bundle: null,
			schema: { type: 'bundle' },
			meta: { enabled: false },
		} as any);

		const pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
		const pgTracker = createTracker(pgDatabase);
		pgTracker.on.update('directus_extensions').response(3);
		const service = new ExtensionsService({ knex: pgDatabase, schema });

		await service.updateOne('bundle-id', { meta: { enabled: false } });

		expect(pgTracker.history.update).toMatchObject([
			{
				sql: oneLine`
					update "directus_extensions" set "enabled" = $1
					where "bundle" = $2 or ("id" = $3)
				`,
				bindings: [false, 'bundle-id', 'bundle-id'],
			},
		]);
	});

	it('leaves a toggled extension outside any bundle alone', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn(),
		} as any);

		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('extension-id');

		const readOneSpy = vi.spyOn(ExtensionsService.prototype, 'readOne')
			.mockResolvedValue({
			id: 'extension-id',
			bundle: null,
			schema: { type: 'interface' },
			meta: { enabled: false, bundle: null },
		} as any);

		const pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
		const pgTracker = createTracker(pgDatabase);
		const service = new ExtensionsService({ knex: pgDatabase, schema });

		await service.updateOne('extension-id', { meta: { enabled: false } });

		expect(readOneSpy).toHaveBeenCalledTimes(1);
		expect(pgTracker.history.all).toEqual([]);
	});

	it('leaves the parent alone when it is not a bundle', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn(),
		} as any);

		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('entry-id');

		const readOneSpy = vi
			.spyOn(ExtensionsService.prototype, 'readOne')
			.mockResolvedValueOnce({
				id: 'entry-id',
				bundle: 'parent-id',
				schema: null,
				meta: { enabled: false },
			} as any)
			.mockResolvedValueOnce({
				id: 'parent-id',
				bundle: null,
				schema: null,
				meta: { enabled: true },
			} as any);

		const pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
		const pgTracker = createTracker(pgDatabase);
		const service = new ExtensionsService({ knex: pgDatabase, schema });

		await service.updateOne('entry-id', { meta: { enabled: false } });

		expect(readOneSpy).toHaveBeenCalledWith('parent-id');
		expect(pgTracker.history.all).toEqual([]);
	});

	it('refuses to toggle an entry of a non-partial bundle', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);
		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('entry-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne')
			.mockResolvedValueOnce({
				id: 'entry-id',
				bundle: 'parent-id',
				schema: { type: 'interface' },
				meta: { enabled: false },
			} as any)
			.mockResolvedValueOnce({
				id: 'parent-id',
				bundle: null,
				schema: { type: 'bundle', partial: false },
				meta: { enabled: true },
			} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient, dialect: 'pg' }),
			schema,
		});

		const update = service.updateOne('entry-id', { meta: { enabled: false } });

		await expect(update).rejects.toThrowError(UnprocessableContentError);

		await expect(update).rejects.toHaveProperty(
			'message',
			oneLine`
				Can't process content. Unable to toggle status of an entry
				for a bundle marked as non partial.
			`,
		);
	});

	it.each([
		[{ id: 'sibling-id' }, true],
		[undefined, false],
	])(oneLine`
		with enabled sibling %j sets the partial bundle to %s
	`, async (sibling, enabled) => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn(),
		} as any);

		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('entry-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne')
			.mockResolvedValueOnce({
				id: 'entry-id',
				bundle: null,
				schema: { type: 'interface' },
				meta: { enabled: false, bundle: 'parent-id' },
			} as any)
			.mockResolvedValueOnce({
				id: 'parent-id',
				bundle: null,
				schema: { type: 'bundle', partial: true },
				meta: { enabled: true },
			} as any);

		const pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
		const pgTracker = createTracker(pgDatabase);
		pgTracker.on.select('directus_extensions').response(sibling);
		pgTracker.on.update('directus_extensions').response(1);
		const service = new ExtensionsService({ knex: pgDatabase, schema });

		await service.updateOne('entry-id', { meta: { enabled: false } });

		expect(pgTracker.history.select).toMatchObject([
			{
				sql: oneLine`
					select * from "directus_extensions"
					where "bundle" = $1 and "enabled" = $2 limit $3
				`,
				bindings: ['parent-id', true, 1],
			},
		]);

		expect(pgTracker.history.update).toMatchObject([
			{
				sql: 'update "directus_extensions" set "enabled" = $1 where "id" = $2',
				bindings: [enabled, 'parent-id'],
			},
		]);
	});

	it('leaves a code bundle alone when one of its entries is toggled', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({
			reload: vi.fn().mockResolvedValue(undefined),
			broadcastReloadNotification: vi.fn(),
		} as any);

		vi.spyOn(ItemsService.prototype, 'updateOne').mockResolvedValue('entry-id');

		vi.spyOn(ExtensionsService.prototype, 'readOne')
			.mockResolvedValueOnce({
				id: 'entry-id',
				bundle: 'parent-id',
				schema: null,
				meta: { enabled: false },
			} as any)
			.mockResolvedValueOnce({
				id: 'parent-id',
				bundle: null,
				schema: { type: 'bundle', partial: true, entriesFrom: 'code' },
				meta: { enabled: true },
			} as any);

		const pgDatabase = knex.default({ client: MockClient, dialect: 'pg' });
		const pgTracker = createTracker(pgDatabase);
		const service = new ExtensionsService({ knex: pgDatabase, schema });

		await service.updateOne('entry-id', { meta: { enabled: false } });

		expect(pgTracker.history.all).toEqual([]);
	});
});

describe('Services / Extensions / updateEntry', () => {
	it('creates the row of an entry that has none, then updates it', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'bundle-id',
			bundle: null,
			schema: { type: 'bundle', entriesFrom: 'code', entries: [] },
			meta: { source: 'module', enabled: true },
		} as any);

		const readByQuerySpy = vi.spyOn(ItemsService.prototype, 'readByQuery')
			.mockResolvedValue([] as any);

		const createOneSpy = vi.spyOn(ItemsService.prototype, 'createOne')
			.mockResolvedValue('entry-id');

		const updateOneSpy = vi.spyOn(ExtensionsService.prototype, 'updateOne')
			.mockResolvedValue({ id: 'entry-id' } as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		expect(
			await service.updateEntry('bundle-id', 'picker', {
				meta: { enabled: false },
			}),
		).toEqual({ id: 'entry-id' });

		expect(readByQuerySpy).toHaveBeenCalledWith({
			filter: { bundle: { _eq: 'bundle-id' }, folder: { _eq: 'picker' } },
			limit: 1,
		});

		expect(isParsedFilter(readByQuerySpy.mock.calls[0]![0].filter)).toBe(true);

		expect(createOneSpy).toHaveBeenCalledWith({
			enabled: true,
			source: 'module',
			bundle: 'bundle-id',
			folder: 'picker',
		});

		expect(updateOneSpy).toHaveBeenCalledWith('entry-id', {
			meta: { enabled: false },
		});
	});

	it('updates the row an entry already has', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'bundle-id',
			bundle: null,
			schema: { type: 'bundle', entriesFrom: 'code', entries: [] },
			meta: { source: 'module', enabled: true },
		} as any);

		vi.spyOn(ItemsService.prototype, 'readByQuery')
			.mockResolvedValue([{ id: 'entry-id' }] as any);

		const createOneSpy = vi.spyOn(ItemsService.prototype, 'createOne');

		const updateOneSpy = vi.spyOn(ExtensionsService.prototype, 'updateOne')
			.mockResolvedValue({ id: 'entry-id' } as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		await service.updateEntry('bundle-id', 'picker', {
			meta: { enabled: true },
		});

		expect(createOneSpy).not.toHaveBeenCalled();

		expect(updateOneSpy).toHaveBeenCalledWith('entry-id', {
			meta: { enabled: true },
		});
	});

	it('creates no row for a payload without meta', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'bundle-id',
			bundle: null,
			schema: { type: 'bundle', entriesFrom: 'code', entries: [] },
			meta: { source: 'module', enabled: true },
		} as any);

		vi.spyOn(ItemsService.prototype, 'readByQuery')
			.mockResolvedValue([] as any);

		const createOneSpy = vi.spyOn(ItemsService.prototype, 'createOne')
			.mockResolvedValue('entry-id');

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		await expect(service.updateEntry('bundle-id', 'picker', {}))
			.rejects.toHaveProperty(
				'message',
				'Invalid payload. "meta" is required.',
			);

		expect(createOneSpy).not.toHaveBeenCalled();
	});

	it('refuses an entry name that is not one plain name', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		const readByQuerySpy = vi.spyOn(ItemsService.prototype, 'readByQuery');
		const createOneSpy = vi.spyOn(ItemsService.prototype, 'createOne');

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const entryUpdate = service.updateEntry('bundle-id', '../../uploads', {
			meta: { enabled: false },
		});

		await expect(entryUpdate).rejects.toThrowError(InvalidPayloadError);

		await expect(entryUpdate).rejects.toHaveProperty(
			'message',
			oneLine`
				Invalid payload. Extension folder "../../uploads"
				must be one folder name.
			`,
		);

		expect(readByQuerySpy).not.toHaveBeenCalled();
		expect(createOneSpy).not.toHaveBeenCalled();
	});

	it('refuses an entry of a bundle not declaring its entries in code', async () => {
		vi.mocked(getExtensionManager).mockReturnValue({} as any);

		vi.spyOn(ExtensionsService.prototype, 'readOne').mockResolvedValue({
			id: 'bundle-id',
			bundle: null,
			schema: { type: 'bundle', entries: [] },
			meta: { source: 'module', enabled: true },
		} as any);

		const service = new ExtensionsService({
			knex: knex.default({ client: MockClient }),
			schema,
		});

		const update = service.updateEntry('bundle-id', 'picker', {
			meta: { enabled: false },
		});

		await expect(update).rejects.toThrowError(InvalidPayloadError);

		await expect(update).rejects.toHaveProperty(
			'message',
			oneLine`
				Invalid payload. Extension "bundle-id" is not a bundle
				declaring its entries in code.
			`,
		);
	});
});
