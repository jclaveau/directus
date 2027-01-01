import { InvalidPayloadError } from '@directus/errors';
import type { Context } from 'liquidjs';

/**
 * 57 A: the `{% capture subject %}` of a rendered template, undefined when it
 * sets none. The capture lands in the context's bottom scope; a
 * `{% render %}` partial gets a scope of its own, so its capture is lost.
 *
 * @throws InvalidPayloadError when the subject is no text or empty
 */
export function readCapturedSubject(
	renderContext: Context,
	templatePath: string,
): string | undefined {
	const bottomScope = renderContext.bottom() as Record<string, unknown>;

	if (!Object.hasOwn(bottomScope, 'subject')) {
		return undefined;
	}

	const capturedSubject = bottomScope['subject'];

	// 436 A: `{% assign subject = nil %}`, an undefined variable or an object
	// is no subject text
	if (typeof capturedSubject !== 'string') {
		throw new InvalidPayloadError({
			reason: `Template ${JSON.stringify(templatePath)} sets a subject`
				+ ' that is not text',
		});
	}

	const templateSubject = capturedSubject
		.replace(/\s+/g, ' ')
		.trim();

	if (templateSubject === '') {
		throw new InvalidPayloadError({
			reason: `Template ${JSON.stringify(templatePath)} sets an empty subject`,
		});
	}

	return templateSubject;
}
