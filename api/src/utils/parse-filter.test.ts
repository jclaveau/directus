import { expect, test } from 'vitest';
import { parseStoredFilter, parseStoredPreset } from './parse-filter.js';

test('a stored filter holding an unreadable $NOW is refused as a query', () => {
	expect(() => {
		parseStoredFilter({ due_on: { _gte: '$NOW(-1 dya)' } }, null);
	}).toThrowError(expect.objectContaining({
		code: 'INVALID_QUERY',
		message: 'Invalid query. "$NOW(-1 dya)" holds no date adjustment.',
	}));
});

test('a stored preset holding an unreadable $NOW is refused as a query', () => {
	expect(() => parseStoredPreset({ due_on: '$NOW(-1 dya)' }, null, {})).toThrowError(
		expect.objectContaining({
			code: 'INVALID_QUERY',
			message: 'Invalid query. "$NOW(-1 dya)" holds no date adjustment.',
		}),
	);
});

test('a stored filter without a $NOW adjustment is parsed as is', () => {
	expect(parseStoredFilter({ status: { _eq: 'draft' } }, null)).toEqual({
		status: { _eq: 'draft' },
	});
});

test('any other error of the parse is rethrown as is', () => {
	expect(() => {
		parseStoredFilter({ status: { _eq: '$CURRENT_USER.id' } }, null, {
			get $CURRENT_USER(): never {
				throw new Error('context unreadable');
			},
		});
	}).toThrowError(new Error('context unreadable'));
});
