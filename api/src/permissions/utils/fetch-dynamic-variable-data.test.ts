import type { Accountability } from '@directus/types';
import { beforeEach, test, vi, expect } from 'vitest';
import { cacheEnabled } from '../../cache-settings.js';
import { getCache, getCacheValue } from '../../cache.js';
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

test('computes identities.verified_email (94 A)', async () => {
	vi.mocked(UsersService.prototype.readOne).mockResolvedValue(withMeta({
		identities: [
			{ email: 'ada@x.test', verified: true },
			{ email: 'guest@x.test', verified: false },
			{ email: null, verified: true },
		],
	}, { scopedCacheFingerprints: [] }));

	const res = await fetchDynamicVariableData(
		{
			accountability: { user: 'user', roles: [] as string[] } as Accountability,
			policies: [],
			dynamicVariableContext: {
				$CURRENT_USER: new Set(['identities.verified_email']),
				$CURRENT_ROLE: new Set(),
				$CURRENT_ROLES: new Set(),
				$CURRENT_POLICIES: new Set(),
			},
		},
		{} as Context,
	);

	expect(UsersService.prototype.readOne).toHaveBeenCalledWith('user', {
		fields: ['identities.email', 'identities.verified'],
	});

	expect(res['$CURRENT_USER']).toStrictEqual({
		identities: [
			{ email: 'ada@x.test', verified: true, verified_email: 'ada@x.test' },
			{ email: 'guest@x.test', verified: false, verified_email: null },
			{ email: null, verified: true, verified_email: null },
		],
	});
});

test('reads identities.email once beside verified_email (94 A)', async () => {
	vi.mocked(UsersService.prototype.readOne).mockResolvedValue(withMeta({
		identities: [],
	}, { scopedCacheFingerprints: [] }));

	await fetchDynamicVariableData(
		{
			accountability: { user: 'user', roles: [] as string[] } as Accountability,
			policies: [],
			dynamicVariableContext: {
				$CURRENT_USER: new Set([
					'identities.email',
					'identities.verified_email',
				]),
				$CURRENT_ROLE: new Set(),
				$CURRENT_ROLES: new Set(),
				$CURRENT_POLICIES: new Set(),
			},
		},
		{} as Context,
	);

	expect(UsersService.prototype.readOne).toHaveBeenCalledWith('user', {
		fields: ['identities.email', 'identities.verified'],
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
