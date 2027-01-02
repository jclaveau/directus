import { InvalidProviderError } from '@directus/errors';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { readMappedRole, readRoleMap } from './role-mapping.js';
import type { ProtocolLogger } from './to-protocol-error.js';

const fakeLogger = { error: vi.fn(), debug: vi.fn() };
const logger = fakeLogger as unknown as ProtocolLogger;

afterEach(() => {
	vi.resetAllMocks();
});

describe('readRoleMap', () => {
	test('reads the mapping, empty when the provider has none', () => {
		expect(readRoleMap(
			{ provider: 'oidc', roleMapping: { staff: 'role-staff' } },
			'openid',
			logger,
		)).toEqual({ staff: 'role-staff' });

		expect(readRoleMap({ provider: 'oidc' }, 'openid', logger)).toEqual({});
	});

	test('refuses a mapping declared without its json: prefix', () => {
		expect(() => {
			return readRoleMap(
				{ provider: 'github', roleMapping: ['staff:role-staff'] },
				'oauth2',
				logger,
			);
		}).toThrow(new InvalidProviderError());

		expect(fakeLogger.error).toHaveBeenCalledExactlyOnceWith(
			'[oauth2:github] Expected a JSON-Object as role mapping, got an Array'
				+ ' instead. Make sure you declare the variable with \'json:\' prefix.',
		);
	});
});

describe('readMappedRole', () => {
	test.each([
		{
			groupsTitle: 'a list',
			groups: ['guests', 'staff'],
			mappedRole: 'role-staff',
		},
		{
			groupsTitle: 'a comma separated text',
			groups: 'guests,staff',
			mappedRole: 'role-staff',
		},
		{
			groupsTitle: 'several mapped groups, the first of the mapping',
			groups: ['staff', 'admins'],
			mappedRole: 'role-admin',
		},
		{
			groupsTitle: 'no mapped group',
			groups: ['guests'],
			mappedRole: 'role-default',
		},
		{
			groupsTitle: 'a claim of another type',
			groups: 7,
			mappedRole: 'role-default',
		},
	])('reads the role from $groupsTitle', ({ groups, mappedRole }) => {
		expect(readMappedRole(
			{ groups },
			{ provider: 'oidc', defaultRoleId: 'role-default' },
			{ admins: 'role-admin', staff: 'role-staff' },
			'openid',
			logger,
		)).toBe(mappedRole);

		expect(fakeLogger.debug).not.toHaveBeenCalled();
	});

	test.each([
		{ teams: undefined },
		{ teams: '' },
		{ teams: [] },
	])('logs an absent or empty claim: $teams', ({ teams }) => {
		expect(readMappedRole(
			{ teams },
			{
				provider: 'github',
				defaultRoleId: 'role-default',
				groupClaimName: 'teams',
			},
			{ staff: 'role-staff' },
			'oauth2',
			logger,
		)).toBe('role-default');

		expect(fakeLogger.debug).toHaveBeenCalledExactlyOnceWith(
			'[oauth2:github] Configured group claim with name "teams" does not exist'
				+ ' or is empty.',
		);
	});

	test('logs nothing for a provider mapping no role', () => {
		expect(readMappedRole({}, { provider: 'github' }, {}, 'oauth2', logger))
			.toBeUndefined();

		expect(fakeLogger.debug).not.toHaveBeenCalled();
	});
});
