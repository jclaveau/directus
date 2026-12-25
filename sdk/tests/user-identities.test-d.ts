import { assertType, describe, test } from 'vitest';
import type {
	DirectusUser,
	DirectusUserEmail,
	DirectusUserPayload,
} from '../src/index.js';

describe('a user reads its addresses through emails', () => {
	test('the user holds emails, each proved by identities', () => {
		assertType<Pick<DirectusUser<any>, 'emails' | 'identities'>>({
			emails: [
				{
					id: '7a0d2c34-5b1e-4f6a-9c8d-1e2f3a4b5c6d',
					user: '0bc7b36a-9ba9-4ce0-83f0-0a526f354e07',
					address: 'ada@example.com',
					contact: true,
					date_created: 'datetime',
					identities: ['4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11'],
				},
			],
			identities: [
				{
					id: '4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
					user: '0bc7b36a-9ba9-4ce0-83f0-0a526f354e07',
					kind: 'google',
					value: '8812',
					date_created: 'datetime',
					email: '7a0d2c34-5b1e-4f6a-9c8d-1e2f3a4b5c6d',
					user_verified: null,
					auth_data: null,
					user_info: null,
					scope: null,
				},
			],
		});

		// @ts-expect-error the addresses live on the user's emails
		assertType<DirectusUser<any>['email']>('ada@example.com');

		// @ts-expect-error the contact address is flagged on the email rows
		assertType<DirectusUser<any>['primary_identity']>(null);

		// @ts-expect-error the contact address is read as contact_email
		assertType<DirectusUser<any>['primary_email']>(null);
	});

	test('the user reads its contact address as contact_email (12 A)', () => {
		assertType<DirectusUser<any>['contact_email']>('ada@example.com');
		assertType<DirectusUser<any>['contact_email']>(null);
	});

	test('a create or update body writes its emails nested', () => {
		assertType<DirectusUserPayload<any>>({
			emails: [{ address: 'ada@example.com' }],
		});

		// @ts-expect-error the api refuses an email key on a users write
		assertType<DirectusUserPayload<any>>({ email: 'ada@example.com' });
	});

	test('an admin creates an address\'s mail-link identity (246 A)', () => {
		assertType<DirectusUserPayload<any>>({
			identities: {
				create: [
					{
						kind: 'mail-link',
						email: '7a0d2c34-5b1e-4f6a-9c8d-1e2f3a4b5c6d',
						user_verified: '0bc7b36a-9ba9-4ce0-83f0-0a526f354e07',
					},
				],
			},
		});

		assertType<DirectusUserPayload<any>>({
			// @ts-expect-error an identity verifies an address, no key of it does
			emails: [{ address: 'ada@example.com', verified: true }],
		});

		// @ts-expect-error the proof is the identity's, no address holds it
		assertType<DirectusUserEmail<any>['verified']>(true);
	});

	test('an export is sent back, its computed fields with it (247 C)', () => {
		assertType<DirectusUserPayload<any>>({
			id: '0bc7b36a-9ba9-4ce0-83f0-0a526f354e07',
			contact_email: 'ada@example.com',
			primary_identifier: 'ada@example.com',
			emails: [
				{
					id: '7a0d2c34-5b1e-4f6a-9c8d-1e2f3a4b5c6d',
					address: 'ada@example.com',
					identities: [
						{
							id: '4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11',
							kind: 'google',
							value: '8812',
						},
					],
				},
			],
			identities: ['4f1f6f0e-9a59-4c5e-8d4b-0c2a6f0d1e11'],
		});
	});
});
