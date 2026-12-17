import { describe, expect, it } from 'vitest';
import { getFieldsFromTemplate } from './get-fields-from-template.js';

describe('getFieldsFromTemplate', () => {
	it('returns an empty array when no value passed', () => {
		expect(getFieldsFromTemplate('')).toStrictEqual([]);
		expect(getFieldsFromTemplate(undefined)).toStrictEqual([]);
		expect(getFieldsFromTemplate(null)).toStrictEqual([]);
	});

	it('returns fields as an array of strings', () => {
		expect(getFieldsFromTemplate('{{ field }}')).toStrictEqual(['field']);
	});

	it.each([
		['{{a}} and {{ b.c }}', ['a', 'b.c']],
		['{{a}}}', ['a']],
		['{{{a}}', ['{a']],
		['{{a{{b}}', ['ab']],
		['{{}}', ['']],
		['{{a}}{{b', ['a']],
		['}}{{a}}', ['a']],
		['{{ é }}', ['é']],
		['{{a\nb}} {{c}}', ['c']],
		['{{a}}\r{{b}}', ['a', 'b']],
		['{{a\u2028b}}', []],
		['no braces', []],
	])('reads the fields of %j as %j', (template, fields) => {
		expect(getFieldsFromTemplate(template)).toStrictEqual(fields);
	});

	it('reads no field from 100k unclosed `{{{{a`', () => {
		const template = `{{{{${'{{{{a'.repeat(100_000)}`;

		expect(getFieldsFromTemplate(template)).toStrictEqual([]);
	});

	it('reads one field after 100k lines opening `{{`', () => {
		expect(getFieldsFromTemplate(`${'{{\n'.repeat(100_000)}{{a}}`)).toStrictEqual([
			'a',
		]);
	});
});
