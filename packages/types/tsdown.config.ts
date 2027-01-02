import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { defineConfig } from 'tsdown';

// The sdk's CommonJS declarations import `@directus/types/sdk` through
// `require`: one bundled .d.cts, next to tsc's ESM output. `./sdk` has no
// runtime code, so the empty .cjs the cjs format emits is removed.
export default defineConfig({
	entry: ['src/sdk/index.ts'],
	outDir: 'dist/sdk',
	format: 'cjs',
	dts: true,
	clean: false,
	hooks: {
		'build:done': async ({ options }) => {
			await rm(join(options.outDir, 'index.cjs'));
		},
	},
});
