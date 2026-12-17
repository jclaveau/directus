import { describe, expect, it } from 'vitest';
import { adjustDate } from './adjust-date.js';

describe('Adjust a given date by a given change in duration.', () => {
	const date = new Date('2021-09-20T21:06:51.517Z');

	it('returns undefined when the adjustment isnt in a supported format', () => {
		expect(adjustDate(date, '-ms1')).toBe(undefined);
	});

	it('subtracts a year from the date', () => {
		const adjustedDate = new Date('2020-09-20T21:06:51.517Z');
		expect(adjustDate(date, '-1.0y')).toStrictEqual(adjustedDate);
	});

	it('subtracts a month from the date', () => {
		const adjustedDate = new Date('2021-08-20T21:06:51.517Z');
		expect(adjustDate(date, '-1.0mo')).toStrictEqual(adjustedDate);
	});

	it('subtracts a week from the date', () => {
		const adjustedDate = new Date('2021-09-13T21:06:51.517Z');
		expect(adjustDate(date, '-1.0weeks')).toStrictEqual(adjustedDate);
	});

	it('subtracts a day from the date', () => {
		const adjustedDate = new Date('2021-09-19T21:06:51.517Z');
		expect(adjustDate(date, '-1.0')).toStrictEqual(adjustedDate);
	});

	it('subtracts an hour from the date', () => {
		const adjustedDate = new Date('2021-09-20T20:06:51.517Z');
		expect(adjustDate(date, '-1.0h')).toStrictEqual(adjustedDate);
	});

	it('subtracts a minute from the date', () => {
		const adjustedDate = new Date('2021-09-20T21:05:51.517Z');
		expect(adjustDate(date, '-1.0minutes')).toStrictEqual(adjustedDate);
	});

	it('subtracts a second from the date', () => {
		const adjustedDate = new Date('2021-09-20T21:06:50.517Z');
		expect(adjustDate(date, '-1.0secs')).toStrictEqual(adjustedDate);
	});

	it('subtracts a millisecond from the date', () => {
		const adjustedDate = new Date('2021-09-20T21:06:51.516Z');
		expect(adjustDate(date, '-1.0ms')).toStrictEqual(adjustedDate);
	});

	it.each([
		['1', '2021-09-21T21:06:51.517Z'],
		['+1', '2021-09-21T21:06:51.517Z'],
		['--1', '2021-09-21T21:06:51.517Z'],
		['15', '2021-10-05T21:06:51.517Z'],
		['1.5', '2021-09-21T21:06:51.517Z'],
		['0001d', '2021-09-21T21:06:51.517Z'],
		['1  days', '2021-09-21T21:06:51.517Z'],
		['1D', '2021-09-21T21:06:51.517Z'],
		['.5h', '2021-09-20T21:36:51.517Z'],
		['1yr', '2022-09-20T21:06:51.517Z'],
	])('adjusts the date by %j to %s', (adjustment, adjusted) => {
		expect(adjustDate(date, adjustment)).toStrictEqual(new Date(adjusted));
	});

	it.each(['1.', '1..5', '.', '', '1x', '1e3', '\u0661', '1 2'])(
		'returns undefined for the unsupported adjustment %j',
		(adjustment) => {
			expect(adjustDate(date, adjustment)).toBe(undefined);
		},
	);

	it('returns undefined on 100k zeros then an unknown unit', () => {
		expect(adjustDate(date, `${'0'.repeat(100_000)}!`)).toBe(undefined);
	});
});
