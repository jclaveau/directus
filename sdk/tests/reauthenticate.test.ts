import { expect, it } from 'vitest';
import { reauthenticate } from '../src/rest/commands/auth/reauthenticate.js';
import { generateTwoFactorSecret } from '../src/rest/commands/utils/users.js';

it('reauthenticate proves the session by the password (12 A)', () => {
	expect(reauthenticate('first-password')()).toEqual({
		method: 'POST',
		path: '/auth/reauthenticate',
		body: '{"password":"first-password"}',
	});
});

it('generateTwoFactorSecret leans on a fresh proof alone (12 A)', () => {
	expect(generateTwoFactorSecret()()).toEqual({
		method: 'POST',
		path: '/users/me/tfa/generate',
		body: '{}',
	});
});

it('generateTwoFactorSecret still sends a password given (12 A)', () => {
	expect(generateTwoFactorSecret('first-password')()).toEqual({
		method: 'POST',
		path: '/users/me/tfa/generate',
		body: '{"password":"first-password"}',
	});
});
