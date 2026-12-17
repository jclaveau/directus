import { describe, expect, it } from 'vitest';
import { REGEX_BETWEEN_PARENS } from './index.js';

describe('REGEX_BETWEEN_PARENS', () => {
	it.each([
		['count(a)', 'a'],
		['count(a.b.c)', 'a.b.c'],
		['fn()(b)', 'b'],
		['fn((a)', '(a'],
		['fn(a)(b)', 'a'],
		['((a))', '(a'],
		['fn)a(b)', 'b'],
		['fn(a)b)', 'a'],
		['(é.ü)', 'é.ü'],
		['( )', ' '],
		['()', undefined],
		['fn()', undefined],
		['fn(a', undefined],
		['x)(y', undefined],
		[')(', undefined],
		['', undefined],
	])('captures the text between parens of %j as %j', (text, captured) => {
		expect(text.match(REGEX_BETWEEN_PARENS)?.[1]).toBe(captured);
	});
});
