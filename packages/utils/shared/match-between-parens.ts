/**
 * Same result as `text.match(/\(([^)]+)\)/)` reduced to `[match, captured]`, in
 * linear time: the regex rescans to the end of the text from every `(` that has
 * no `)` after it.
 */
export function matchBetweenParens(text: string): [string, string] | null {
	let openIndex = text.indexOf('(');

	while (openIndex !== -1) {
		const closeIndex = text.indexOf(')', openIndex + 1);

		if (closeIndex === -1) {
			return null;
		}

		if (closeIndex > openIndex + 1) {
			const captured = text.slice(openIndex + 1, closeIndex);

			return [`(${captured})`, captured];
		}

		openIndex = text.indexOf('(', closeIndex + 1);
	}

	return null;
}
