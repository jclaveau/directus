import { expect, it } from 'vitest';
import {
	createMyIdentity,
	updateIdentity,
} from '../src/rest/commands/utils/users.js';

it('createMyIdentity posts an email identity', () => {
	expect(createMyIdentity('ada2@example.com')()).toEqual({
		method: 'POST',
		path: '/users/me/identities',
		body: '{"kind":"email","value":"ada2@example.com"}',
	});
});

it('createMyIdentity refuses an empty value', () => {
	expect(() => createMyIdentity('')()).toThrow(new Error('Value cannot be empty'));
});

it('updateIdentity patches the identity on the authenticated user', () => {
	expect(updateIdentity('4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11', { primary: true })())
		.toEqual({
			method: 'PATCH',
			path: '/users/me/identities/4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
			body: '{"primary":true}',
		});
});

it('updateIdentity refuses an empty identity', () => {
	expect(() => updateIdentity('', { primary: true })())
		.toThrow(new Error('Identity cannot be empty'));
});
