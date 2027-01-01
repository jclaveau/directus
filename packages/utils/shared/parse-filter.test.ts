import type { Filter, Policy, User } from '@directus/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	InvalidDateAdjustmentError,
	parseFilter,
	parseFilterDynamicVariables,
} from './parse-filter.js';

describe('#parseFilter', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(1632431505992));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('should accept empty filter object', () => {
		const filter = {};

		const parsedFilter = parseFilter(filter, null);

		expect(parsedFilter).toEqual({});
	});

	it('should accept empty object for key', () => {
		const filter = { field_a: {} };

		const parsedFilter = parseFilter(filter, null);

		expect(parsedFilter).toEqual({ field_a: {} });
	});

	it('returns the filter when passed accountability with only a role', () => {
		const mockFilter = { _and: [{ field: { _eq: 'field' } }] } as Filter;
		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockFilter);
	});

	it('properly shifts up implicit logical operator', () => {
		const mockFilter = {
			date_field: {
				_and: [
					{
						_gte: '2023-10-01T00:00:00',
					},
					{
						_lt: '2023-11-01T00:00:00',
					},
				],
			},
		} as Filter;

		const mockResult = {
			_and: [
				{
					date_field: {
						_gte: '2023-10-01T00:00:00',
					},
				},
				{
					date_field: {
						_lt: '2023-11-01T00:00:00',
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('properly shifts up implicit logical operator twice', () => {
		const mockFilter = {
			article_field: {
				date_field: {
					_and: [
						{
							_gte: '2023-10-01T00:00:00',
						},
						{
							_lt: '2023-11-01T00:00:00',
						},
					],
				},
			},
		} as Filter;

		const mockResult = {
			_and: [
				{
					article_field: {
						date_field: {
							_gte: '2023-10-01T00:00:00',
						},
					},
				},
				{
					article_field: {
						date_field: {
							_lt: '2023-11-01T00:00:00',
						},
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('properly shifts up implicit logical operator three times', () => {
		const mockFilter = {
			i_really_dont_know: {
				article_field: {
					date_field: {
						_and: [
							{
								_gte: '2023-10-01T00:00:00',
							},
							{
								_lt: '2023-11-01T00:00:00',
							},
						],
					},
				},
			},
		} as Filter;

		const mockResult = {
			_and: [
				{
					i_really_dont_know: {
						article_field: {
							date_field: {
								_gte: '2023-10-01T00:00:00',
							},
						},
					},
				},
				{
					i_really_dont_know: {
						article_field: {
							date_field: {
								_lt: '2023-11-01T00:00:00',
							},
						},
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('properly shifts up nested implicit logical operators', () => {
		const mockFilter = {
			i_really_dont_know: {
				_or: [
					{
						article_field: {
							date_field: {
								_and: [
									{
										_gte: '2023-10-01T00:00:00',
									},
									{
										_lt: '2023-11-01T00:00:00',
									},
								],
							},
						},
					},
					{
						other_field: {
							date_field: {
								_and: [
									{
										_gte: '2023-10-01T00:00:00',
									},
									{
										_lt: '2023-11-01T00:00:00',
									},
								],
							},
						},
					},
				],
			},
		} as Filter;

		const mockResult = {
			_or: [
				{
					_and: [
						{
							i_really_dont_know: {
								article_field: { date_field: { _gte: '2023-10-01T00:00:00' } },
							},
						},
						{
							i_really_dont_know: {
								article_field: { date_field: { _lt: '2023-11-01T00:00:00' } },
							},
						},
					],
				},
				{
					_and: [
						{
							i_really_dont_know: {
								other_field: { date_field: { _gte: '2023-10-01T00:00:00' } },
							},
						},
						{
							i_really_dont_know: {
								other_field: { date_field: { _lt: '2023-11-01T00:00:00' } },
							},
						},
					],
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('properly shifts up nested implicit logical operators', () => {
		const mockFilter = {
			i_really_dont_know: {
				some_field: {
					_or: [
						{
							article_field: {
								date_field: {
									_and: [
										{
											_gte: '2023-10-01T00:00:00',
										},
										{
											_lt: '2023-11-01T00:00:00',
										},
									],
								},
							},
						},
						{
							other_field: {
								date_field: {
									_and: [
										{
											_gte: '2023-10-01T00:00:00',
										},
										{
											_lt: '2023-11-01T00:00:00',
										},
									],
								},
							},
						},
					],
				},
			},
		} as Filter;

		const mockResult = {
			_or: [
				{
					_and: [
						{
							i_really_dont_know: {
								some_field: {
									article_field: { date_field: { _gte: '2023-10-01T00:00:00' } },
								},
							},
						},
						{
							i_really_dont_know: {
								some_field: {
									article_field: { date_field: { _lt: '2023-11-01T00:00:00' } },
								},
							},
						},
					],
				},
				{
					_and: [
						{
							i_really_dont_know: {
								some_field: {
									other_field: { date_field: { _gte: '2023-10-01T00:00:00' } },
								},
							},
						},
						{
							i_really_dont_know: {
								some_field: {
									other_field: { date_field: { _lt: '2023-11-01T00:00:00' } },
								},
							},
						},
					],
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('properly shifts up nested implicit logical operators', () => {
		const mockFilter = {
			_and: [
				{
					_or: [
						{
							some_field: {
								_and: [
									{
										article_field: {
											date_field: {
												_gte: '2023-10-01T00:00:00',
											},
										},
									},
									{
										article_field: {
											date_field: {
												_lt: '2023-11-01T00:00:00',
											},
										},
									},
								],
							},
						},
					],
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					_or: [
						{
							_and: [
								{
									some_field: {
										article_field: { date_field: { _gte: '2023-10-01T00:00:00' } },
									},
								},
								{
									some_field: {
										article_field: { date_field: { _lt: '2023-11-01T00:00:00' } },
									},
								},
							],
						},
					],
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('leaves explicit logical operator as is', () => {
		const mockFilter = {
			_and: [
				{
					date_field: {
						_gte: '2023-10-01T00:00:00',
					},
				},
				{
					date_field: {
						_lt: '2023-11-01T00:00:00',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					date_field: {
						_gte: '2023-10-01T00:00:00',
					},
				},
				{
					date_field: {
						_lt: '2023-11-01T00:00:00',
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('returns the filter includes an _in it parses the filter with a deepMap', () => {
		const mockFilter = {
			_and: [
				{
					status: {
						_in: 'published',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					status: {
						_in: ['published'],
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('returns the filter includes an _in it parses the filter with a deepMap', () => {
		const mockFilter = {
			_and: [
				{
					status: {
						_in: 'published,draft',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					status: {
						_in: ['published', 'draft'],
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('returns the date', () => {
		const mockFilter = {
			_and: [
				{
					date: {
						_eq: '$NOW',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					date: {
						_eq: new Date(),
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('returns the filter includes an _in it parses the filter with a deepMap', () => {
		const mockFilter = {
			_and: [
				{
					status: {
						_in: ['published', 'draft'],
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockFilter);
	});

	it('does proper type casting', () => {
		const mockFilter = {
			_and: [
				{
					status: {
						_eq: 'true',
					},
				},
				{
					field: {
						_eq: 'false',
					},
				},
				{
					field2: {
						_eq: 'null',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					status: {
						_eq: true,
					},
				},
				{
					field: {
						_eq: false,
					},
				},
				{
					field2: {
						_eq: null,
					},
				},
			],
		};

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('properly skips type casting', () => {
		const mockFilter = {
			_and: [
				{
					status: {
						_eq: 'true',
					},
				},
				{
					field: {
						_eq: 'false',
					},
				},
				{
					field2: {
						_eq: 'null',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					status: {
						_eq: 'true',
					},
				},
				{
					field: {
						_eq: 'false',
					},
				},
				{
					field2: {
						_eq: 'null',
					},
				},
			],
		};

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability, undefined, true)).toStrictEqual(mockResult);
	});

	it('replaces the user from accountability to $CURRENT_USER', () => {
		const mockFilter = {
			_and: [
				{
					owner: {
						_eq: '$CURRENT_USER',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					owner: {
						_eq: 'user',
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin', user: 'user' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('replaces the role from accountability to $CURRENT_ROLE', () => {
		const mockFilter = {
			_and: [
				{
					owner: {
						_eq: '$CURRENT_ROLE',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					owner: {
						_eq: 'admin',
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('replaces the roles from accountability to $CURRENT_ROLES', () => {
		const mockFilter = {
			_and: [
				{
					owner: {
						_in: '$CURRENT_ROLES',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					owner: {
						_in: ['admin'],
					},
				},
			],
		} as Filter;

		const mockAccountability = { roles: ['admin'] };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it('adjusts the date by 1 day', () => {
		const mockFilter = {
			date: {
				_eq: '$NOW(-1 day)',
			},
		} as Filter;

		const mockResult = {
			date: {
				_eq: new Date('2021-09-22T21:11:45.992Z'),
			},
		} as Filter;

		const mockAccountability = { role: 'admin', user: 'user' };
		expect(parseFilter(mockFilter, mockAccountability)).toStrictEqual(mockResult);
	});

	it.each([
		['$NOW()', new Date('2021-09-23T21:11:45.992Z')],
		['$NOW()(-1 day)', new Date('2021-09-22T21:11:45.992Z')],
	])('reads the adjustment of %j as %j', (now, adjusted) => {
		expect(parseFilter({ date: { _eq: now } }, null)).toStrictEqual({
			date: { _eq: adjusted },
		});
	});

	it.each([
		['$NOW((-1 day)', '"$NOW((-1 day)" holds no date adjustment'],
		['$NOW(-1 dya)', '"$NOW(-1 dya)" holds no date adjustment'],
		[
			'$NOW(99999999 years)',
			'"$NOW(99999999 years)" holds no date adjustment',
		],
	])('refuses %j with %j', (now, message) => {
		expect(() => parseFilter({ date: { _eq: now } }, null)).toThrowError(
			new InvalidDateAdjustmentError(message),
		);
	});

	it('names its date adjustment error for the logs', () => {
		expect(() => parseFilter({ date: { _eq: '$NOW(-1 dya)' } }, null))
			.toThrowError(expect.objectContaining({
				name: 'InvalidDateAdjustmentError',
			}));
	});

	it('reads no adjustment of `$NOW)` then 100k opening parens', () => {
		const now = `$NOW)${'('.repeat(100_000)}`;

		expect(parseFilter({ date: { _eq: now } }, null)).toStrictEqual({
			date: { _eq: new Date('2021-09-23T21:11:45.992Z') },
		});
	});

	it('replaces field from user using the $CURRENT_USER variable', () => {
		const mockFilter = {
			_and: [
				{
					field: {
						_eq: '$CURRENT_USER.additional_field',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					field: {
						_eq: 'example-value',
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin', user: 'user' };
		const mockContext = { $CURRENT_USER: { additional_field: 'example-value' } as unknown as User };
		expect(parseFilter(mockFilter, mockAccountability, mockContext)).toStrictEqual(mockResult);
	});

	it('replaces nested field from user using the $CURRENT_USER variable', () => {
		const mockFilter = {
			_and: [
				{
					field: {
						_eq: '$CURRENT_USER.additional_relation.field',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					field: {
						_eq: 'example-value',
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin', user: 'user' };
		const mockContext = { $CURRENT_USER: { additional_relation: { field: 'example-value' } } as unknown as User };
		expect(parseFilter(mockFilter, mockAccountability, mockContext)).toStrictEqual(mockResult);
	});

	it('replaces nested field from user using the $CURRENT_USER variable', () => {
		const mockFilter = {
			_and: [
				{
					field: {
						_in: ['$CURRENT_USER.o2m.nested_o2m.field'],
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					field: {
						_in: ['example-value'],
					},
				},
			],
		} as Filter;

		const mockAccountability = { role: 'admin', user: 'user' };

		const mockContext = {
			$CURRENT_USER: { o2m: [{ nested_o2m: [{ field: 'example-value' }] }] } as unknown as User,
		};

		expect(parseFilter(mockFilter, mockAccountability, mockContext)).toStrictEqual(mockResult);
	});

	it('replaces the policies with the ids of the $CURRENT_POLICIES variable', () => {
		const mockFilter = {
			_and: [
				{
					owner: {
						_in: '$CURRENT_POLICIES',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					owner: {
						_in: ['policy-1'],
					},
				},
			],
		} as Filter;

		const mockAccountability = {};
		const mockContext = { $CURRENT_POLICIES: [{ id: 'policy-1' }] as unknown as Policy[] };
		expect(parseFilter(mockFilter, mockAccountability, mockContext)).toStrictEqual(mockResult);
	});

	it('replaces field from policies using the $CURRENT_POLICIES variable', () => {
		const mockFilter = {
			_and: [
				{
					owner: {
						_in: '$CURRENT_POLICIES.key',
					},
				},
			],
		} as Filter;

		const mockResult = {
			_and: [
				{
					owner: {
						_in: ['policy-key'],
					},
				},
			],
		} as Filter;

		const mockAccountability = {};
		const mockContext = { $CURRENT_POLICIES: [{ key: 'policy-key' }] as unknown as Policy[] };
		expect(parseFilter(mockFilter, mockAccountability, mockContext)).toStrictEqual(mockResult);
	});
});

describe('#parseFilterDynamicVariables', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2027-01-01T00:00:00.000Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('resolves the variables as parseFilter does, in their shape', () => {
		expect(parseFilterDynamicVariables(
			{
				title: { _eq: '$NOW' },
				due: { _gt: '$NOW(-1 day)' },
				owner: { _eq: '$CURRENT_USER' },
				email: { _eq: '$CURRENT_USER.email' },
				role: { _eq: '$CURRENT_ROLE' },
				policy: { _in: '$CURRENT_POLICIES' },
				_or: [{ label: { _eq: 'null' } }, { label: { _eq: 'true' } }],
				author: { _some: { name: { _eq: '$CURRENT_USER.first_name' } } },
			} as Filter,
			{ user: 'user-1', role: 'role-1', roles: ['role-1'] },
			{
				$CURRENT_USER: {
					email: 'user-1@example.com',
					first_name: 'Ada',
				} as unknown as User,
				$CURRENT_POLICIES: [{ id: 'policy-1' }] as unknown as Policy[],
			},
		)).toStrictEqual({
			title: { _eq: new Date('2027-01-01T00:00:00.000Z') },
			due: { _gt: new Date('2026-12-31T00:00:00.000Z') },
			owner: { _eq: 'user-1' },
			email: { _eq: 'user-1@example.com' },
			role: { _eq: 'role-1' },
			policy: { _in: ['policy-1'] },
			_or: [{ label: { _eq: 'null' } }, { label: { _eq: 'true' } }],
			author: { _some: { name: { _eq: 'Ada' } } },
		});
	});

	it('splits a list of $NOW before resolving each, as parseFilter does', () => {
		expect(parseFilterDynamicVariables(
			{
				due: {
					_between: '$NOW(-30 days),$NOW(-7 days)',
					_in: '$NOW(-1 day),$NOW',
				},
			} as Filter,
			null,
		)).toStrictEqual({
			due: {
				_between: [
					new Date('2026-12-02T00:00:00.000Z'),
					new Date('2026-12-25T00:00:00.000Z'),
				],
				_in: [
					new Date('2026-12-31T00:00:00.000Z'),
					new Date('2027-01-01T00:00:00.000Z'),
				],
			},
		});
	});

	it('keeps a node of the parsed filters as it is', () => {
		const parsedNode = { _eq: '$NOW' };

		expect(parseFilterDynamicVariables(
			{ label: parsedNode, due: { _eq: '$NOW' } } as Filter,
			null,
			{},
			new WeakSet([parsedNode]),
		)).toStrictEqual({
			label: { _eq: '$NOW' },
			due: { _eq: new Date('2027-01-01T00:00:00.000Z') },
		});
	});

	it('refuses a $NOW adjustment it cannot read', () => {
		expect(() => {
			return parseFilterDynamicVariables(
				{ due: { _eq: '$NOW(-1 dya)' } } as Filter,
				null,
			);
		}).toThrowError(new InvalidDateAdjustmentError(
			'"$NOW(-1 dya)" holds no date adjustment',
		));
	});
});
