import { expect, test, vi } from 'vitest';

vi.mock('@/lang', () => {
	return { translateAPIError: (error: unknown) => `translated ${error}` };
});

import { describeApiError, readApiError } from './api-error';

test('reads the first error of an axios and of an sdk refusal', () => {
	const refusal = {
		message: 'Invalid user credentials.',
		extensions: { code: 'INVALID_CREDENTIALS' },
	};

	expect(readApiError({ response: { data: { errors: [refusal] } } }))
		.toBe(refusal);

	expect(readApiError({ errors: [refusal] })).toBe(refusal);
	expect(readApiError(new Error('Network Error'))).toBe(null);
	expect(readApiError(null)).toBe(null);
});

test('shows the reason of a refused payload', () => {
	expect(describeApiError({
		errors: [{
			message: 'Invalid payload. "gmail.fr" receives no mail.',
			extensions: {
				code: 'INVALID_PAYLOAD',
				reason: '"gmail.fr" receives no mail',
			},
		}],
	})).toBe('"gmail.fr" receives no mail.');
});

test('shows the message of an address refusal', () => {
	expect(describeApiError({
		errors: [{
			message: 'Another account uses "ana@new.io". Log in to it with Google.',
			extensions: { code: 'ADDRESS_ON_OTHER_ACCOUNT' },
		}],
	})).toBe('Another account uses "ana@new.io". Log in to it with Google.');
});

// 474 A: the refusal of a proof from another browser names what to do
test('shows the message of a proof opened in another browser', () => {
	expect(describeApiError({
		errors: [{
			message: 'This proof was opened in another browser. Sign in with'
				+ ' Mock OpenID again from this one.',
			extensions: { code: 'PROOF_OF_OTHER_BROWSER', provider: 'Mock OpenID' },
		}],
	})).toBe('This proof was opened in another browser. Sign in with Mock OpenID'
		+ ' again from this one.');
});

test('translates the code of any other refusal', () => {
	expect(describeApiError({
		errors: [{
			message: 'Invalid user credentials.',
			extensions: { code: 'INVALID_CREDENTIALS' },
		}],
	})).toBe('translated INVALID_CREDENTIALS');

	expect(describeApiError(new Error('Network Error')))
		.toBe('translated Error: Network Error');
});
