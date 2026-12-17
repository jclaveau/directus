import { isNil } from './lodash-es-used.js';

// The characters a regex `.` refuses: a `{{…}}` never spans two lines
const LINE_TERMINATOR = /[\n\r\u2028\u2029]/;

export function getFieldsFromTemplate(template?: string | null): string[] {
	if (isNil(template)) return [];

	const fields: string[] = [];

	for (const templateLine of template.split(LINE_TERMINATOR)) {
		let openIndex = templateLine.indexOf('{{');

		while (openIndex !== -1) {
			const closeIndex = templateLine.indexOf('}}', openIndex + 2);

			if (closeIndex === -1) {
				break;
			}


			fields.push(templateLine.slice(openIndex, closeIndex + 2));
			openIndex = templateLine.indexOf('{{', closeIndex + 2);
		}
	}

	return fields.map((field) => {
		return field.replace(/{{/g, '').replace(/}}/g, '').trim();
	});
}
