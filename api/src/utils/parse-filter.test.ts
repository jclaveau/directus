import { expect, test } from 'vitest';
import {
	isParsedFilter,
	markParsedFilter,
	parseStoredFilter,
	parseStoredPreset,
	refuseUnsavableFieldMeta,
	refuseUnsavableFilter,
	refuseUnsavablePreset,
} from './parse-filter.js';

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

test('a saved filter holding an unreadable $NOW is refused as a payload', () => {
	expect(() => {
		refuseUnsavableFilter({ due_on: { _gte: '$NOW(-1 dya)' } });
	}).toThrowError(expect.objectContaining({
		code: 'INVALID_PAYLOAD',
		message: 'Invalid payload. "$NOW(-1 dya)" holds no date adjustment.',
	}));
});

test('a saved preset holding an unreadable $NOW is refused as a payload', () => {
	expect(() => {
		refuseUnsavablePreset({ due_on: '$NOW(-1 dya)' });
	}).toThrowError(expect.objectContaining({
		code: 'INVALID_PAYLOAD',
		message: 'Invalid payload. "$NOW(-1 dya)" holds no date adjustment.',
	}));
});

test('a saved filter failing the parse otherwise is left to the read', () => {
	expect(refuseUnsavableFilter({ area: { _intersects: 'not json' } }))
		.toBeUndefined();
});

test('a saved filter or preset that is no object is not parsed', () => {
	expect(refuseUnsavableFilter(null)).toBeUndefined();
	expect(refuseUnsavableFilter('$NOW(-1 dya)')).toBeUndefined();
	expect(refuseUnsavablePreset(null)).toBeUndefined();
	expect(refuseUnsavablePreset('$NOW(-1 dya)')).toBeUndefined();
});

test('a saved condition rule holding an unreadable $NOW is refused', () => {
	expect(() => {
		refuseUnsavableFieldMeta({
			conditions: [
				{ name: 'empty' },
				{ name: 'overdue', rule: { due_on: { _lt: '$NOW(-1 dya)' } } },
			],
		});
	}).toThrowError(expect.objectContaining({
		code: 'INVALID_PAYLOAD',
		message: 'Invalid payload. "$NOW(-1 dya)" holds no date adjustment.',
	}));
});

test('a saved field meta without conditions passes', () => {
	expect(refuseUnsavableFieldMeta(null)).toBeUndefined();
	expect(refuseUnsavableFieldMeta({ conditions: null })).toBeUndefined();
});

test('a filter marked resolved marks each node in it', () => {
	const titleFilter = { title: { _eq: '$NOW' } };

	markParsedFilter({ _and: [titleFilter] });

	expect(isParsedFilter(titleFilter)).toBe(true);
	expect(isParsedFilter(titleFilter.title)).toBe(true);
});
