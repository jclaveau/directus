import { expect, it } from 'vitest';
import { reauthenticate } from '../src/rest/commands/auth/reauthenticate.js';
import {
	enableTwoFactor,
	generateTwoFactorSecret,
} from '../src/rest/commands/utils/users.js';

it('reauthenticate proves the session by the password (12 A)', () => {
	expect(reauthenticate('first-password')()).toEqual({
		method: 'POST',
		path: '/auth/reauthenticate',
		body: '{"password":"first-password"}',
	});
});

it('reauthenticate sends the OTP beside the password (453 A)', () => {
	expect(reauthenticate('first-password', '123456')()).toEqual({
		method: 'POST',
		path: '/auth/reauthenticate',
		body: '{"password":"first-password","otp":"123456"}',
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

it('enableTwoFactor leans on a fresh proof alone (313 A)', () => {
	expect(enableTwoFactor('S3CR3T', '123456')()).toEqual({
		method: 'POST',
		path: '/users/me/tfa/enable',
		body: '{"secret":"S3CR3T","otp":"123456"}',
	});
});

it('enableTwoFactor sends a password given (313 A)', () => {
	expect(enableTwoFactor('S3CR3T', '123456', 'first-password')()).toEqual({
		method: 'POST',
		path: '/users/me/tfa/enable',
		body: '{"secret":"S3CR3T","otp":"123456","password":"first-password"}',
	});
});
