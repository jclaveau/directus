import { afterEach, expect, test, vi } from 'vitest';
import {
	assertHashWithinInstanceCosts,
} from './assert-hash-within-instance-costs.js';

const { mockedEnv } = vi.hoisted(() => {
	return { mockedEnv: { values: {} as Record<string, unknown> } };
});

vi.mock('@directus/env', () => {
	return { useEnv: () => mockedEnv.values };
});

afterEach(() => {
	mockedEnv.values = {};
});

test('refuses a hash asking more passes than the argon2 default', () => {
	expect(() => {
		return assertHashWithinInstanceCosts(
			'$argon2id$v=19$m=65536,p=4,t=4$c2FsdHNhbHRzYWx0$aGFzaA',
		);
	}).toThrow(
		'Invalid payload. "hash" asks t=4, above this instance\'s'
		+ ' HASH_TIME_COST 3.',
	);
});

test('refuses a hash asking more threads than the argon2 default', () => {
	expect(() => {
		return assertHashWithinInstanceCosts(
			'$argon2id$v=19$m=65536,p=5,t=3$c2FsdHNhbHRzYWx0$aGFzaA',
		);
	}).toThrow(
		'Invalid payload. "hash" asks p=5, above this instance\'s'
		+ ' HASH_PARALLELISM 4.',
	);
});

test('refuses a hash asking more memory than the argon2 default', () => {
	expect(() => {
		return assertHashWithinInstanceCosts(
			'$argon2id$v=19$m=65537,p=4,t=3$c2FsdHNhbHRzYWx0$aGFzaA',
		);
	}).toThrow(
		'Invalid payload. "hash" asks m=65537, above this instance\'s'
		+ ' HASH_MEMORY_COST 65536.',
	);
});

test('bounds a hash by the HASH_* variables the instance hashes with', () => {
	mockedEnv.values = { HASH_TIME_COST: 10 };

	expect(() => {
		return assertHashWithinInstanceCosts(
			'$argon2id$v=19$m=65536,p=4,t=10$c2FsdHNhbHRzYWx0$aGFzaA',
		);
	}).not.toThrow();

	expect(() => {
		return assertHashWithinInstanceCosts(
			'$argon2id$v=19$m=65536,p=4,t=11$c2FsdHNhbHRzYWx0$aGFzaA',
		);
	}).toThrow(
		'Invalid payload. "hash" asks t=11, above this instance\'s'
		+ ' HASH_TIME_COST 10.',
	);
});

test('refuses a negative parameter argon2 reads as a huge one', () => {
	expect(() => {
		return assertHashWithinInstanceCosts(
			'$argon2id$v=19$m=65536,p=4,t=-1$c2FsdHNhbHRzYWx0$aGFzaA',
		);
	}).toThrow(
		'Invalid payload. "hash" asks t=4294967295, above this instance\'s'
		+ ' HASH_TIME_COST 3.',
	);
});

test('refuses a repeated parameter whichever occurrence asks more', () => {
	expect(() => {
		return assertHashWithinInstanceCosts(
			'$argon2id$v=19$m=65536,p=4,t=300,t=3$c2FsdHNhbHRzYWx0$aGFzaA',
		);
	}).toThrow(
		'Invalid payload. "hash" asks t=300, above this instance\'s'
		+ ' HASH_TIME_COST 3.',
	);
});

test('lets a hash at or below the instance costs through', () => {
	expect(() => {
		return assertHashWithinInstanceCosts(
			'$argon2id$v=19$m=65536,p=4,t=3$c2FsdHNhbHRzYWx0$aGFzaA',
		);
	}).not.toThrow();

	expect(() => {
		return assertHashWithinInstanceCosts(
			'$argon2id$m=4096,p=1,t=1$c2FsdHNhbHRzYWx0$aGFzaA',
		);
	}).not.toThrow();
});

test('leaves a hash it cannot read to argon2.verify', () => {
	expect(() => assertHashWithinInstanceCosts('not-a-hash')).not.toThrow();
	expect(() => assertHashWithinInstanceCosts(42)).not.toThrow();
});
