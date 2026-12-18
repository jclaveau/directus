import type { Permission } from '@directus/types';
import { describe, expect, test } from 'vitest';
import { userAddressSearchFilter } from './user-address-search.js';

describe('userAddressSearchFilter (113 A)', () => {
	test('adds nothing to the search of another collection', () => {
		expect(userAddressSearchFilter('articles', 'ada', [])).toBe(null);
	});

	test('matches every address for a reader without permissions', () => {
		expect(userAddressSearchFilter('directus_users', 'ada', [])).toStrictEqual({
			emails: { _some: { address: { _icontains: 'ada' } } },
		});
	});

	test('adds nothing for a reader of no address', () => {
		// as any: only the fields the filter reads
		expect(userAddressSearchFilter('directus_users', 'ada', [
			{
				collection: 'directus_users',
				fields: ['*'],
				permissions: {},
			},
			{
				collection: 'directus_user_emails',
				fields: ['id', 'verified'],
				permissions: {},
			},
			{
				collection: 'directus_user_emails',
				fields: null,
				permissions: {},
			},
		] as any as Permission[])).toBe(null);
	});

	test.each([{}, null])('matches every address under the rule %j', (
		addressRule,
	) => {
		// as any: only the fields the filter reads
		expect(userAddressSearchFilter('directus_users', 'ada', [
			{
				collection: 'directus_user_emails',
				fields: ['address'],
				permissions: { user: { _eq: 'u-1' } },
			},
			{
				collection: 'directus_user_emails',
				fields: ['*'],
				permissions: addressRule,
			},
		] as any as Permission[])).toStrictEqual({
			emails: { _some: { address: { _icontains: 'ada' } } },
		});
	});

	test('matches the addresses one of the rules grants', () => {
		// as any: only the fields the filter reads
		expect(userAddressSearchFilter('directus_users', 'ada', [
			{
				collection: 'directus_user_emails',
				fields: ['address'],
				permissions: { user: { _eq: 'u-1' } },
			},
			{
				collection: 'directus_user_emails',
				fields: ['*'],
				permissions: { verified: { _eq: true } },
			},
		] as any as Permission[])).toStrictEqual({
			emails: {
				_some: {
					_and: [
						{ address: { _icontains: 'ada' } },
						{
							_or: [
								{ user: { _eq: 'u-1' } },
								{ verified: { _eq: true } },
							],
						},
					],
				},
			},
		});
	});
});
