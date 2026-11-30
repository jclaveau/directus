import { expect, it } from 'vitest';
import { addIdentity, updateIdentity } from '../src/rest/commands/utils/users.js';

it('addIdentity posts a password identity', () => {
	expect(addIdentity('ada2@example.com')()).toEqual({
		method: 'POST',
		path: '/users/me/identities',
		body: '{"kind":"password","value":"ada2@example.com"}',
	});
});

it('addIdentity sends the password of an account that has none', () => {
	expect(addIdentity('ada@example.com', 'p4ss')()).toEqual({
		method: 'POST',
		path: '/users/me/identities',
		body: '{"kind":"password","value":"ada@example.com","password":"p4ss"}',
	});
});

it('addIdentity refuses an empty value', () => {
	expect(() => addIdentity('')()).toThrow(new Error('Value cannot be empty'));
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
