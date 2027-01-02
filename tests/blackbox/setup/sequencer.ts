import { findIndex } from 'lodash-es';
import fs from 'node:fs/promises';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { filesForShard } from './shard-files';
import {
	type BlackboxProject,
	flatAfterList,
	sequentialTestsList,
} from './sequential-tests';

export default class CustomSequencer extends BaseSequencer {
	// Split files across `--shard=i/n` jobs, but keep every `before` file in each
	// shard — the ordering barrier needs them. `sort()` then orders whatever this
	// shard runs and writes the per-shard totalTestsCount and after chain.
	override async shard(files: TestSpecification[]) {
		const shard = this.ctx.config.shard;

		if (!shard) {
			return files;
		}

		const mine = new Set(
			filesForShard(
				files.map((spec) => spec.moduleId),
				files[0]!.project.name as BlackboxProject,
				shard.index,
				shard.count,
			),
		);

		return files.filter((spec) => mine.has(spec.moduleId));
	}

	override async sort(files: TestSpecification[]) {
		const project = files[0]!.project.name as BlackboxProject;

		if (files.length > 1) {
			const list = sequentialTestsList[project];

			// If specified, only run these tests sequentially
			if (list.only.length > 0) {
				const onlyTests = [];

				for (const sequentialTest of list.only) {
					const testIndex = findIndex(files, (spec) => {
						return spec.moduleId.endsWith(sequentialTest);
					});

					if (testIndex !== -1) {
						const test = files[testIndex];

						if (test) {
							onlyTests.push(test);
						}
					} else {
						throw new Error(`Non-existent test file "${sequentialTest}" in "only" list`);
					}
				}

				files = onlyTests;
			} else {
				for (const sequentialTest of list.before.slice().reverse()) {
					const testIndex = findIndex(files, (spec) => {
						return spec.moduleId.endsWith(sequentialTest);
					});

					if (testIndex !== -1) {
						const test = files.splice(testIndex, 1)[0];

						if (test) {
							files.unshift(test);
						}
					}
					else if (!this.ctx.config.shard) {
						// A sharded run legitimately lacks some sequential files;
						// guard full runs only
						throw new Error(`Non-existent test file "${sequentialTest}" in "before" list`);
					}
				}

				for (const sequentialTest of flatAfterList(project)) {
					const testIndex = findIndex(files, (spec) => {
						return spec.moduleId.endsWith(sequentialTest);
					});

					if (testIndex !== -1) {
						const test = files.splice(testIndex, 1)[0];

						if (test) {
							files.push(test);
						}
					}
					else if (!this.ctx.config.shard) {
						// A sharded run legitimately lacks some sequential files;
						// guard full runs only
						throw new Error(`Non-existent test file "${sequentialTest}" in "after" list`);
					}
				}
			}
		}

		// The before entries this shard runs: the first shard alone runs the ones
		// nothing else reads from, so the others count fewer slots.
		const beforeFiles = sequentialTestsList[project].before.filter((entry) => {
			return files.some((spec) => spec.moduleId.endsWith(entry));
		});

		// The after entries this shard actually runs, in the order sorted above.
		// `setup/sequential-gate.ts` counts its barrier slots back from the end of THIS
		// list — the project-wide one would wait on completions that never happen
		// in a shard that only got part of the chain.
		const afterFiles = flatAfterList(project).filter((entry) => {
			return files.some((spec) => spec.moduleId.endsWith(entry));
		});

		// Expose sequencer data to setup & tests
		await fs.writeFile(
			'sequencer-data.json',
			JSON.stringify({
				totalTestsCount: files.length,
				beforeFiles,
				afterFiles,
			}),
		);

		return files;
	}
}
