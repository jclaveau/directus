import { expect, it } from 'vitest';
import { deleteMyIdentity } from '../src/rest/commands/utils/users.js';

it('deleteMyIdentity deletes the identity on the authenticated user', () => {
	expect(deleteMyIdentity('4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11')()).toEqual({
		method: 'DELETE',
		path: '/users/me/identities/4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
	});
});

it('deleteMyIdentity refuses an empty identity', () => {
	expect(() => deleteMyIdentity('')())
		.toThrow(new Error('Identity cannot be empty'));
});
