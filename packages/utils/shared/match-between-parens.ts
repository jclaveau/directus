/**
 * Same result as `functionCall.match(/\(([^)]+)\)/)` reduced to
 * `[match, captured]`, in linear time: the regex rescans to the end of the call
 * from every `(` that has no `)` after it.
 */
export function matchBetweenParens(functionCall: string): [string, string] | null {
	let openIndex = functionCall.indexOf('(');

	while (openIndex !== -1) {
		const closeIndex = functionCall.indexOf(')', openIndex + 1);

		if (closeIndex === -1) {
			return null;
		}

		if (closeIndex > openIndex + 1) {
			const functionArgument = functionCall.slice(openIndex + 1, closeIndex);

			return [`(${functionArgument})`, functionArgument];
		}

		openIndex = functionCall.indexOf('(', closeIndex + 1);
	}

	return null;
}
