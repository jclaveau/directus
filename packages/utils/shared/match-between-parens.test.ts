import { describe, expect, it } from 'vitest';
import { matchBetweenParens } from './index.js';

describe('matchBetweenParens', () => {
	it.each([
		['count(a)', ['(a)', 'a']],
		['count(a.b.c)', ['(a.b.c)', 'a.b.c']],
		['fn()(b)', ['(b)', 'b']],
		['fn((a)', ['((a)', '(a']],
		['fn(a)(b)', ['(a)', 'a']],
		['((a))', ['((a)', '(a']],
		['fn)a(b)', ['(b)', 'b']],
		['fn(a)b)', ['(a)', 'a']],
		['(é.ü)', ['(é.ü)', 'é.ü']],
		['( )', ['( )', ' ']],
		['()', null],
		['fn()', null],
		['fn(a', null],
		['x)(y', null],
		[')(', null],
		['', null],
	])('matches the parens of %j as %j', (text, matched) => {
		expect(matchBetweenParens(text)).toStrictEqual(matched);
	});

	it('returns null on a closing paren then 100k opening ones', () => {
		expect(matchBetweenParens(`)${'('.repeat(100_000)}`)).toBe(null);
	});
});
