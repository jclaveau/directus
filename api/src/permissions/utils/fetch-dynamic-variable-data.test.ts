import type { Accountability } from '@directus/types';
import { beforeEach, describe, test, vi, expect } from 'vitest';
import { cacheEnabled } from '../../cache-settings.js';
import { getCache, getCacheValue, setCacheValue } from '../../cache.js';
import { readResponseCacheClears } from '../../scoped-cache/fill-guard.js';
import { PoliciesService } from '../../services/policies.js';
import { UsersService } from '../../services/users.js';
import { RolesService } from '../../services/roles.js';
import { withMeta } from '../../utils/read-meta.js';
import type { Context } from '../types.js';
import { fetchDynamicVariableData } from './fetch-dynamic-variable-data.js';
import type { DynamicVariableContext } from './extract-required-dynamic-variable-context.js';

vi.mock('../../cache.js', () => {
	return {
		getCache: vi.fn(() => ({ cache: null })),
		getCacheValue: vi.fn(),
		setCacheValue: vi.fn(),
	};
});

vi.mock('../../cache-settings.js', () => ({ cacheEnabled: vi.fn(() => false) }));

vi.mock('../../cache-config.js', () => ({ resolvedCacheTtl: () => '5m' }));

vi.mock('../../scoped-cache/fill-guard.js', () => {
	return { readResponseCacheClears: vi.fn() };
});

vi.mock('../../services/users.js', () => ({
	UsersService: vi.fn(),
}));

vi.mock('../../services/roles.js', () => ({
	RolesService: vi.fn(),
}));

vi.mock('../../services/policies.js', () => ({
	PoliciesService: vi.fn(),
}));

beforeEach(() => {
	UsersService.prototype.readOne = vi.fn();
	RolesService.prototype.readOne = vi.fn();
	RolesService.prototype.readMany = vi.fn();
	PoliciesService.prototype.readMany = vi.fn();
});

test('Returns filter context for current user', async () => {
	const user = withMeta({}, { scopedCacheFingerprints: [] });

	const dynamicVariableContext: DynamicVariableContext = {
		$CURRENT_USER: new Set(['email']),
		$CURRENT_ROLE: new Set(),
		$CURRENT_ROLES: new Set(),
		$CURRENT_POLICIES: new Set(),
	};

	vi.mocked(UsersService.prototype.readOne).mockResolvedValue(user);

	const res = await fetchDynamicVariableData(
		{
			accountability: { user: 'user', roles: [] as string[] } as Accountability,
			policies: [],
			dynamicVariableContext,
		},
		{} as Context,
	);

	expect(res['$CURRENT_USER']).toBe(user);
	expect(UsersService.prototype.readOne).toHaveBeenCalledWith('user', { fields: ['email'] });
});

test('computes emails.verified_address (94 A)', async () => {
	vi.mocked(UsersService.prototype.readOne).mockResolvedValue(withMeta({
		emails: [
			{ address: 'ada@x.test', identities: [{ id: 'ada-proof' }] },
			{ address: 'guest@x.test', identities: [] },
			{ address: null, identities: [{ id: 'null-proof' }] },
		],
	}, { scopedCacheFingerprints: [] }));

	const res = await fetchDynamicVariableData(
		{
			accountability: { user: 'user', roles: [] as string[] } as Accountability,
			policies: [],
			dynamicVariableContext: {
				$CURRENT_USER: new Set(['emails.verified_address']),
				$CURRENT_ROLE: new Set(),
				$CURRENT_ROLES: new Set(),
				$CURRENT_POLICIES: new Set(),
			},
		},
		{} as Context,
	);

	expect(UsersService.prototype.readOne).toHaveBeenCalledWith('user', {
		fields: ['emails.address', 'emails.identities.id'],
	});

	expect(res['$CURRENT_USER']).toStrictEqual({
		emails: [
			{
				address: 'ada@x.test',
				identities: [{ id: 'ada-proof' }],
				verified_address: 'ada@x.test',
			},
			{ address: 'guest@x.test', identities: [], verified_address: null },
			{
				address: null,
				identities: [{ id: 'null-proof' }],
				verified_address: null,
			},
		],
	});
});

test('reads emails.address once beside verified_address (94 A)', async () => {
	vi.mocked(UsersService.prototype.readOne).mockResolvedValue(withMeta({
		emails: [],
	}, { scopedCacheFingerprints: [] }));

	await fetchDynamicVariableData(
		{
			accountability: { user: 'user', roles: [] as string[] } as Accountability,
			policies: [],
			dynamicVariableContext: {
				$CURRENT_USER: new Set([
					'emails.address',
					'emails.verified_address',
				]),
				$CURRENT_ROLE: new Set(),
				$CURRENT_ROLES: new Set(),
				$CURRENT_POLICIES: new Set(),
			},
		},
		{} as Context,
	);

	expect(UsersService.prototype.readOne).toHaveBeenCalledWith('user', {
		fields: ['emails.address', 'emails.identities.id'],
	});
});

test('Returns filter context for current role', async () => {
	const role = withMeta({}, { scopedCacheFingerprints: [] });

	const dynamicVariableContext: DynamicVariableContext = {
		$CURRENT_USER: new Set(),
		$CURRENT_ROLE: new Set(['name']),
		$CURRENT_ROLES: new Set(),
		$CURRENT_POLICIES: new Set(),
	};

	vi.mocked(RolesService.prototype.readOne).mockResolvedValue(role);

	const res = await fetchDynamicVariableData(
		{
			dynamicVariableContext,
			accountability: { role: 'role', roles: [] as string[] } as Accountability,
			policies: [],
		},
		{} as Context,
	);

	expect(res['$CURRENT_ROLE']).toBe(role);
	expect(RolesService.prototype.readOne).toHaveBeenCalledWith('role', { fields: ['name'] });
});

test('Returns filter context for current policies', async () => {
	const policies = withMeta([] as any[], { scopedCacheFingerprints: [] });

	const dynamicVariableContext: DynamicVariableContext = {
		$CURRENT_USER: new Set(),
		$CURRENT_ROLE: new Set(),
		$CURRENT_ROLES: new Set(),
		$CURRENT_POLICIES: new Set(['name']),
	};

	vi.mocked(PoliciesService.prototype.readMany).mockResolvedValue(policies);

	const res = await fetchDynamicVariableData(
		{
			dynamicVariableContext,
			accountability: { roles: [] as string[] } as Accountability,
			policies: ['policy-1'],
		},
		{} as Context,
	);

	expect(res['$CURRENT_POLICIES']).toBe(policies);
	expect(PoliciesService.prototype.readMany).toHaveBeenCalledWith(['policy-1'], { fields: ['name', 'id'] });
});

// Nothing fills it while serving is off, so what it holds was filled before and
// may be stale.
test('reads no filter context from a cache that is not serving', async () => {
	const currentUser = withMeta({}, { scopedCacheFingerprints: [] });

	vi.mocked(getCache).mockReturnValue({ cache: {} } as never);
	vi.mocked(cacheEnabled).mockReturnValue(false);
	vi.mocked(getCacheValue).mockResolvedValue({ email: 'stale@example.com' });
	vi.mocked(UsersService.prototype.readOne).mockResolvedValue(currentUser);

	const contextData = await fetchDynamicVariableData(
		{
			accountability: { user: 'user', roles: [] as string[] } as Accountability,
			policies: [],
			dynamicVariableContext: {
				$CURRENT_USER: new Set(['email']),
				$CURRENT_ROLE: new Set(),
				$CURRENT_ROLES: new Set(),
				$CURRENT_POLICIES: new Set(),
			},
		},
		{} as Context,
	);

	expect(contextData['$CURRENT_USER']).toBe(currentUser);
	expect(getCacheValue).not.toHaveBeenCalled();
});

// 311 A: the entry bears no tag, so what a clear misses stays until its TTL.
describe('a filter context fetched while the response cache is cleared', () => {
	const deleteEntry = vi.fn();

	beforeEach(() => {
		vi.mocked(setCacheValue).mockReset();
		vi.mocked(readResponseCacheClears).mockReset();
		deleteEntry.mockReset();

		vi.mocked(getCache).mockReturnValue({
			cache: { delete: deleteEntry },
		} as never);

		vi.mocked(cacheEnabled).mockReturnValue(true);
		vi.mocked(getCacheValue).mockResolvedValue(undefined);

		vi.mocked(UsersService.prototype.readOne).mockResolvedValue(
			withMeta({ email: 'ada@x.test' }, { scopedCacheFingerprints: [] }),
		);
	});

	const readCurrentUser = () => {
		return fetchDynamicVariableData(
			{
				accountability: {
					user: 'user',
					roles: [] as string[],
				} as Accountability,
				policies: [],
				dynamicVariableContext: {
					$CURRENT_USER: new Set(['email']),
					$CURRENT_ROLE: new Set(),
					$CURRENT_ROLES: new Set(),
					$CURRENT_POLICIES: new Set(),
				},
			},
			{} as Context,
		);
	};

	test('is stored when no clear ran', async () => {
		vi.mocked(readResponseCacheClears).mockResolvedValue(null);

		await readCurrentUser();

		expect(setCacheValue).toHaveBeenCalledWith(
			{ delete: deleteEntry },
			expect.stringMatching(/^filter-context-CURRENT_USER-/),
			{ email: 'ada@x.test' },
			300_000,
		);

		expect(deleteEntry).not.toHaveBeenCalled();
	});

	test('is not stored after a clear during the fetch', async () => {
		vi.mocked(readResponseCacheClears)
			.mockResolvedValueOnce('1')
			.mockResolvedValue('2');

		const contextData = await readCurrentUser();

		expect(contextData['$CURRENT_USER']).toEqual({ email: 'ada@x.test' });
		expect(setCacheValue).not.toHaveBeenCalled();
	});

	test('reads the counter before the fetch', async () => {
		vi.mocked(readResponseCacheClears).mockResolvedValue('1');

		await readCurrentUser();

		expect(readResponseCacheClears)
			.toHaveBeenCalledBefore(vi.mocked(UsersService.prototype.readOne));
	});

	test('is never read once a clear ran since its store', async () => {
		vi.mocked(getCacheValue).mockClear();
		vi.mocked(readResponseCacheClears).mockResolvedValue('1');

		await readCurrentUser();

		vi.mocked(readResponseCacheClears).mockResolvedValue('2');

		await readCurrentUser();

		const storedKey = vi.mocked(setCacheValue).mock.calls[0]![1];

		expect(vi.mocked(getCacheValue).mock.calls[0]![1]).toBe(storedKey);
		expect(vi.mocked(getCacheValue).mock.calls[1]![1]).not.toBe(storedKey);
	});

	test('is dropped after a clear during the store', async () => {
		vi.mocked(readResponseCacheClears)
			.mockResolvedValueOnce('1')
			.mockResolvedValueOnce('1')
			.mockResolvedValue('2');

		await readCurrentUser();

		expect(setCacheValue).toHaveBeenCalledOnce();

		expect(deleteEntry).toHaveBeenCalledExactlyOnceWith(
			expect.stringMatching(/^filter-context-CURRENT_USER-/),
		);
	});

	test('is not stored while the counter cannot be read', async () => {
		vi.mocked(readResponseCacheClears).mockResolvedValue(undefined);

		vi.mocked(getCacheValue).mockClear();

		await readCurrentUser();

		expect(getCacheValue).not.toHaveBeenCalled();
		expect(setCacheValue).not.toHaveBeenCalled();
	});
});
