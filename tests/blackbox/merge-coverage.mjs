/* eslint-disable no-console */
// Merge the per-server istanbul dumps written by api/src/server.ts on shutdown (one file per
// spawned blackbox server) into a single lcov report for Codecov's `blackbox` flag. The dumps
// are keyed by source path (src/controllers/*.ts, src/auth/protocols/*.ts, ...)
// because the build is instrumented with `unbundle: true`, so the lcov maps
// straight onto the api sources.
import libCoverage from 'istanbul-lib-coverage';
import libReport from 'istanbul-lib-report';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import reports from 'istanbul-reports';

// istanbul-lib-* are CommonJS; named ESM imports fail under Node, so destructure the default.
const { createCoverageMap } = libCoverage;
const { createContext } = libReport;

const dir = process.env['COVERAGE_DIR'];

if (!dir) {
	console.error('COVERAGE_DIR unset — nothing to merge');
	process.exit(0);
}

const map = createCoverageMap({});
let merged = 0;
let skipped = 0;

for (const file of readdirSync(dir)) {
	if (!file.startsWith('cov-')) {
		continue;
	}

	// A server killed between the write and the rename of its dump.
	if (file.endsWith('.json.partial')) {
		console.warn(`skipped ${file}: never finished writing`);
		skipped++;
		continue;
	}

	if (!file.endsWith('.json')) {
		continue;
	}

	let dumpCoverage;

	// One unreadable dump must not cost the shard every other server's coverage.
	try {
		dumpCoverage = JSON.parse(readFileSync(join(dir, file), 'utf8'));
	}
	catch (error) {
		console.warn(`skipped ${file}: ${error.message}`);
		skipped++;
		continue;
	}

	map.merge(dumpCoverage);
	merged++;
}

const fileCount = map.files().length;

console.log(`merged ${merged} dumps, skipped ${skipped} → ${fileCount} files`);

const context = createContext({ dir, coverageMap: map });
reports.create('lcovonly', { file: 'lcov.info' }).execute(context);
console.log(`wrote ${join(dir, 'lcov.info')}`);

// The per-shard input of branch-audit.mjs, which merges every shard of a run.
reports.create('json', { file: 'coverage-final.json' }).execute(context);
console.log(`wrote ${join(dir, 'coverage-final.json')}`);
