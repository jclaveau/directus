import fs from 'node:fs/promises';
import path from 'node:path';
import { assert, describe, it } from 'vitest';

describe('Test Exported Types', () => {
	it('should export all schema files', async () => {
		const index = await getFileLines('schema/index.ts');
		const files = await getNonIndexFileNamesIn('schema');

		for (const file of files) {
			assert(isExportingAllFrom(file, index), `SDK schema file "${file}" is not exported`);
		}
	});

	it('should export all type files', async () => {
		const index = await getFileLines('types/index.ts');
		const files = await getNonIndexFileNamesIn('types');

		for (const file of files) {
			assert(isExportingAllFrom(file, index), `SDK type file "${file}" is not exported`);
		}
	});
});

const sdkTypesRoot = path.resolve(
	path.join(import.meta.dirname, '..', '..', 'packages', 'types', 'src', 'sdk'),
);

async function getNonIndexFileNamesIn(dir: string) {
	const files: string[] = [];

	const iterator = fs.glob('*.ts', {
		withFileTypes: true,
		cwd: path.join(sdkTypesRoot, dir),
	});

	for await (const entry of iterator) {
		if (!entry.isFile() || entry.name === 'index.ts') continue;
		files.push(entry.name.replace(/\.ts$/, ''));
	}

	return files;
}

async function getFileLines(file: string) {
	const contents = await fs.readFile(path.join(sdkTypesRoot, file), 'utf8');
	return contents.split('\n');
}

function isExportingAllFrom(file: string, lines: string[]) {
	return lines.includes(`export * from './${file}.js';`) || lines.includes(`export type * from './${file}.js';`);
}
