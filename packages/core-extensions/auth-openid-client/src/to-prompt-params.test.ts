import { expect, test } from 'vitest';
import { toPromptParams } from './to-prompt-params.js';

test.each([
	{ prompt: false, loginHint: undefined, params: { prompt: undefined } },
	{ prompt: true, loginHint: undefined, params: { prompt: 'consent' } },
	{ prompt: 'none', loginHint: undefined, params: { prompt: 'none' } },
	{
		prompt: 'none',
		loginHint: 'ana@x.io',
		params: { prompt: 'none', login_hint: 'ana@x.io' },
	},
] as const)('a $prompt prompt hinting $loginHint asks $params', ({
	prompt,
	loginHint,
	params,
}) => {
	expect(toPromptParams(prompt, loginHint)).toStrictEqual(params);
});
