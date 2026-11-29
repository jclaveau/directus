import { assertType, describe, test } from 'vitest';
import type { DirectusUser, DirectusUserPayload } from '../src/index.js';
import type { registerUser } from '../src/rest/commands/utils/users.js';

describe('a user reads its emails through identities', () => {
	test('the user holds identities and no email', () => {
		assertType<Pick<DirectusUser<any>, 'identities'>>({
			identities: [
				{
					id: '4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
					user: '0bc7b36a-9ba9-4ce0-83f0-0a526f354e07',
					kind: 'password',
					value: 'ada@example.com',
					verified: true,
					primary: true,
					date_created: 'datetime',
					email: null,
					auth_data: null,
					user_info: null,
					scope: null,
				},
			],
		});

		// @ts-expect-error the email lives on the user's identities
		assertType<DirectusUser<any>['email']>('ada@example.com');

		// @ts-expect-error the first identity is flagged on the identity rows
		assertType<DirectusUser<any>['primary_identity']>(null);
	});

	test('a create or update body writes its identities nested', () => {
		assertType<DirectusUserPayload<any>>({
			identities: [{ kind: 'password', value: 'ada@example.com' }],
		});

		// @ts-expect-error the api refuses an email key on a users write
		assertType<DirectusUserPayload<any>>({ email: 'ada@example.com' });
	});

	test('a register sends the token mailed to an address held unverified', () => {
		assertType<Parameters<typeof registerUser>[2]>({ token: 'mailed-token' });
	});
});
