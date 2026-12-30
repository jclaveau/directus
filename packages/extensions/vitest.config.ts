import { defineConfig } from 'vitest/config';
import { VITEST_MAX_WORKERS } from '../../vitest.max-workers.ts';

export default defineConfig({
	test: {
		maxWorkers: VITEST_MAX_WORKERS,
		// The `*.test-d.ts` files here assert the public types. Without this they
		// are collected by nothing and silently never run. A type error in any
		// other file under src/ fails the run too.
		typecheck: {
			enabled: true,
			tsconfig: './src/tsconfig.json',
		},
	},
});
