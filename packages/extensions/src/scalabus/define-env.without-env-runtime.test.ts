import { expect, test, vi } from 'vitest';
import { defineEnv } from './define-env.js';

// A bundle calling defineEnv must not carry @directus/env at runtime
vi.mock('@directus/env', () => {
	throw new Error('defineEnv imports @directus/env at runtime');
});

test('refuses a core prefix without importing @directus/env', () => {
	expect(() => defineEnv({ prefix: 'DB_', vars: {} }))
		.toThrow(new Error('Env prefix "DB_" is core\'s.'));
});
