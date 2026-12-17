import { ServiceUnavailableError } from '@directus/errors';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { download } from '@directus/extensions-registry';
import { afterEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => {
	return {
		env: {
			EXTENSIONS_LOCATION: 'remote',
			TEMP_PATH: '/tmp/directus',
		} as Record<string, unknown>,
		list: vi.fn(),
		location: vi.fn(),
		remove: vi.fn(),
	};
});

vi.mock('@directus/env', () => ({ useEnv: () => mocks.env }));

vi.mock('../../../storage/index.js', () => {
	return {
		getStorage: async () => ({ location: mocks.location }),
	};
});

vi.mock('@directus/extensions-registry', () => {
	return { download: vi.fn(async () => null) };
});

vi.mock('@directus/storage-driver-local', () => {
	return {
		default: vi.fn(function () {
			return { write: vi.fn(), list: async function* () {} };
		}),
	};
});

vi.mock('tar', () => ({ extract: vi.fn() }));

vi.mock('node:fs/promises', async (importOriginal) => {
	return {
		...(await importOriginal<typeof import('node:fs/promises')>()),
		mkdir: vi.fn(),
		readFile: vi.fn(),
		rm: vi.fn(),
	};
});

vi.mock('../../../logger/index.js', () => {
	return { useLogger: () => ({ warn: vi.fn() }) };
});

import { InstallationManager } from './manager.js';

afterEach(() => {
	vi.restoreAllMocks();
});

test('uninstall deletes the version folder from the storage location', async () => {
	mocks.list.mockImplementation(async function* () {
		yield 'extensions/.registry/version-id/package.json';
		yield 'extensions/.registry/version-id/dist/api.js';
	});

	mocks.location.mockReturnValue({
		list: mocks.list,
		delete: mocks.remove,
	});

	await new InstallationManager().uninstall('version-id');

	expect(mocks.location).toHaveBeenCalledWith('remote');
	expect(mocks.list).toHaveBeenCalledWith('extensions/.registry/version-id/');

	expect(mocks.remove.mock.calls).toEqual([
		['extensions/.registry/version-id/package.json'],
		['extensions/.registry/version-id/dist/api.js'],
	]);
});

test('uninstall leaves a folder whose name starts with the folder', async () => {
	const deleteDiskFile = vi.fn();

	// A storage disk lists every file whose path starts with the prefix.
	mocks.location.mockReturnValue({
		list: async function* (prefix: string) {
			yield* [
				'extensions/.registry/a/index.js',
				'extensions/.registry/abc/index.js',
			].filter((filepath) => filepath.startsWith(prefix));
		},
		delete: deleteDiskFile,
	});

	await new InstallationManager().uninstall('a');

	expect(deleteDiskFile.mock.calls).toEqual([
		['extensions/.registry/a/index.js'],
	]);
});

test('install refuses a version the registry returns no tarball for', async () => {
	await expect(new InstallationManager().install('version-id'))
		.rejects
		.toThrow(new ServiceUnavailableError({
			service: 'marketplace',
			reason: 'Could not download and extract the extension',
		}));

	expect(mkdir).toHaveBeenCalledWith(
		'/tmp/directus/marketplace/version-id',
		{ recursive: true },
	);

	expect(rm).toHaveBeenCalledWith(
		'/tmp/directus/marketplace/version-id',
		{ recursive: true },
	);
});

test('install uploads into the EXTENSIONS_LOCATION disk', async () => {
	// as: an empty stream stands in for the downloaded tarball
	vi.mocked(download).mockResolvedValueOnce(new ReadableStream() as any);

	vi.mocked(readFile).mockResolvedValueOnce(JSON.stringify({
		'name': 'directus-extension-demo',
		'version': '1.0.0',
		'directus:extension': {
			type: 'interface',
			path: 'dist/index.js',
			source: 'src/index.ts',
			host: '^11.0.0',
		},
	}));

	mocks.location.mockReturnValue({ write: vi.fn() });

	await new InstallationManager().install('version-id');

	expect(mocks.location).toHaveBeenCalledWith('remote');
});
