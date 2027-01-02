import { expect, it } from 'vitest';
import {
	readAuthEvent,
	readAuthEvents,
} from '../src/rest/commands/read/auth-events.js';
import {
	verifyProvenEmail,
	mailMyEmailVerification,
	mailUserEmailVerification,
	readEmailProvingProviders,
	deleteMyEmail,
	takeBackUnverifiedEmail,
	registerUserWithProvenAddress,
	registerUserVerify,
	updateMyEmail,
} from '../src/rest/commands/utils/users.js';

it('mailMyEmailVerification asks a link for the address', () => {
	expect(mailMyEmailVerification('ada2@example.com')()).toEqual({
		method: 'POST',
		path: '/users/me/emails',
		body: '{"address":"ada2@example.com"}',
	});
});

it('mailMyEmailVerification sends the page the link opens', () => {
	expect(mailMyEmailVerification(
		'ada2@example.com',
		'https://front.test/verify',
	)()).toEqual({
		method: 'POST',
		path: '/users/me/emails',
		body: '{"address":"ada2@example.com","verification_url":"https://front.test/verify"}',
	});
});

it('readEmailProvingProviders lists the providers proving the address (12 A)', () => {
	expect(readEmailProvingProviders('ada@gmail.com')()).toEqual({
		method: 'GET',
		path: '/users/me/emails/proving-providers',
		params: { address: 'ada@gmail.com' },
	});
});

it('mailMyEmailVerification refuses an empty address', () => {
	expect(() => mailMyEmailVerification('')())
		.toThrow(new Error('Address cannot be empty'));
});

it('updateMyEmail patches the address on the authenticated user', () => {
	expect(updateMyEmail(
		'4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
		{ contact: true },
	)()).toEqual({
		method: 'PATCH',
		path: '/users/me/emails/4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
		body: '{"contact":true}',
	});
});

it('updateMyEmail refuses an empty primary key', () => {
	expect(() => updateMyEmail('', { contact: true })())
		.toThrow(new Error('Email cannot be empty'));
});

it('deleteMyEmail deletes the address of the authenticated user', () => {
	expect(deleteMyEmail('4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11')()).toEqual({
		method: 'DELETE',
		path: '/users/me/emails/4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
	});
});

it('deleteMyEmail refuses an empty primary key', () => {
	expect(() => deleteMyEmail('')()).toThrow(new Error('Email cannot be empty'));
});

it('mailUserEmailVerification asks a link for the address of a user', () => {
	expect(mailUserEmailVerification(
		'9d3c1b9e-6f0b-4a53-9f2e-6d0a4c2b7e10',
		'ada2@example.com',
	)()).toEqual({
		method: 'POST',
		path: '/users/9d3c1b9e-6f0b-4a53-9f2e-6d0a4c2b7e10/emails',
		body: '{"address":"ada2@example.com"}',
	});
});

it('mailUserEmailVerification refuses an empty user', () => {
	expect(() => mailUserEmailVerification('', 'ada2@example.com')())
		.toThrow(new Error('User cannot be empty'));
});

it('registerUserVerify posts the token, with the password when given', () => {
	expect(registerUserVerify('the-token')()).toEqual({
		method: 'POST',
		path: '/users/emails/verify',
		body: '{"token":"the-token"}',
	});

	expect(registerUserVerify('the-token', 'secret')()).toEqual({
		method: 'POST',
		path: '/users/emails/verify',
		body: '{"token":"the-token","password":"secret"}',
	});
});

it('the verify commands send the OTP beside the password (462 A)', () => {
	expect(registerUserVerify('the-token', 'secret', '123456')()).toEqual({
		method: 'POST',
		path: '/users/emails/verify',
		body: '{"token":"the-token","password":"secret","otp":"123456"}',
	});

	expect(verifyProvenEmail('the-proof', 'secret', '123456')()).toEqual({
		method: 'POST',
		path: '/users/emails/verify-proven',
		body: '{"proof":"the-proof","password":"secret","otp":"123456"}',
	});
});

it('the proof commands post the proof', () => {
	expect(registerUserWithProvenAddress('the-proof')()).toEqual({
		method: 'POST',
		path: '/users/register/proven-address',
		body: '{"proof":"the-proof"}',
	});

	expect(verifyProvenEmail('the-proof', 'secret')()).toEqual({
		method: 'POST',
		path: '/users/emails/verify-proven',
		body: '{"proof":"the-proof","password":"secret"}',
	});

	expect(takeBackUnverifiedEmail('the-proof')()).toEqual({
		method: 'POST',
		path: '/users/me/emails/take-back-unverified',
		body: '{"proof":"the-proof"}',
	});
});

it('takeBackUnverifiedEmail refuses an empty proof', () => {
	expect(() => takeBackUnverifiedEmail('')())
		.toThrow(new Error('Proof cannot be empty'));
});

it('the auth events are read like the activity', () => {
	expect(readAuthEvents({ limit: 1 })()).toEqual({
		method: 'GET',
		path: '/auth-events',
		params: { limit: 1 },
	});

	expect(readAuthEvent(12)()).toEqual({
		method: 'GET',
		path: '/auth-events/12',
		params: {},
	});
});
