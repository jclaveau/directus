import argon2 from 'argon2';
import { afterEach, expect, test, vi } from 'vitest';
import { generateHash } from './generate-hash.js';

const { mockedEnv } = vi.hoisted(() => {
	return { mockedEnv: { values: {} as Record<string, unknown> } };
});

vi.mock('@directus/env', () => {
	return { useEnv: () => mockedEnv.values };
});

vi.mock('argon2', () => {
	return { default: { hash: vi.fn(async () => '$argon2id$hashed') } };
});

afterEach(() => {
	mockedEnv.values = {};
	vi.restoreAllMocks();
});

test('hashes with the argon2 default costs when no HASH_* is set', async () => {
	await expect(generateHash('secret')).resolves.toBe('$argon2id$hashed');

	expect(argon2.hash).toHaveBeenCalledWith('secret', {
		memoryCost: 65_536,
		timeCost: 3,
		parallelism: 4,
	});
});

test('hashes with the HASH_* variables over the argon2 default costs', async () => {
	mockedEnv.values = {
		HASH_TIME_COST: 5,
		HASH_ASSOCIATED_DATA: 'context',
	};

	await generateHash('secret');

	expect(argon2.hash).toHaveBeenLastCalledWith('secret', {
		memoryCost: 65_536,
		timeCost: 5,
		parallelism: 4,
		associatedData: Buffer.from('context'),
	});
});
