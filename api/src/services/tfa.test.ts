import { InvalidPayloadError } from '@directus/errors';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { authenticator } from 'otplib';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ItemsService } from './items.js';
import { TFAService } from './tfa.js';

vi.mock('../database/index.js', () => ({ default: vi.fn() }));

const db = knex.default({ client: MockClient });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
});

describe('generateTFA', () => {
	test('labels the secret with the contact address', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-ada',
			address: 'ada@example.com',
		});

		tracker.on.select('"directus_user_identities"')
			.response({ id: 'proof-ada' });

		tracker.on.select('directus_users').response({ tfa_secret: null });

		tracker.on.select('directus_settings')
			.response({ project_name: 'Scalabus' });

		vi.spyOn(authenticator, 'generateSecret').mockReturnValue('SECRET');

		const generated = await new TFAService({ knex: db, schema: {} as any })
			.generateTFA('user-id-1');

		expect(generated).toStrictEqual({
			secret: 'SECRET',
			url: 'otpauth://totp/Scalabus:ada%40example.com'
				+ '?secret=SECRET&period=30&digits=6&algorithm=SHA1&issuer=Scalabus',
		});

		expect(tracker.history.select.map(({ bindings }) => bindings))
			.toStrictEqual([
				['user-id-1', 1],
				['user-id-1', true, 1],
				['email-ada', 1],
				[1],
			]);
	});

	test('refuses an account without email', async () => {
		tracker.on.select('"directus_user_emails"').response(undefined);
		tracker.on.select('directus_users').response({ tfa_secret: null });

		await expect(new TFAService({ knex: db, schema: {} as any })
			.generateTFA('user-id-2'))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'User must have a valid email to enable TFA',
			}));
	});

	test('refuses an unverified contact address (329 A)', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-squat',
			address: 'squat@example.com',
		});

		tracker.on.select('"directus_user_identities"').response(undefined);
		tracker.on.select('directus_users').response({ tfa_secret: null });

		await expect(new TFAService({ knex: db, schema: {} as any })
			.generateTFA('user-id-3'))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'Verify your contact address before enabling TFA',
			}));
	});
});

describe('enableTFA', () => {
	test('writes the secret once the contact address is verified', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-ada',
			address: 'ada@example.com',
		});

		tracker.on.select('"directus_user_identities"')
			.response({ id: 'proof-ada' });

		tracker.on.select('directus_users').response({ tfa_secret: null });
		vi.spyOn(authenticator, 'check').mockReturnValue(true);

		const updateOne = vi.spyOn(ItemsService.prototype, 'updateOne')
			.mockResolvedValue('user-id-1');

		await new TFAService({ knex: db, schema: {} as any })
			.enableTFA('user-id-1', '123456', 'SECRET');

		expect(updateOne.mock.calls).toStrictEqual([
			['user-id-1', { tfa_secret: 'SECRET' }],
		]);
	});

	test('refuses an unverified contact address (329 A)', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-squat',
			address: 'squat@example.com',
		});

		tracker.on.select('"directus_user_identities"').response(undefined);
		tracker.on.select('directus_users').response({ tfa_secret: null });
		vi.spyOn(authenticator, 'check').mockReturnValue(true);

		const updateOne = vi.spyOn(ItemsService.prototype, 'updateOne')
			.mockResolvedValue('user-id-3');

		await expect(new TFAService({ knex: db, schema: {} as any })
			.enableTFA('user-id-3', '123456', 'SECRET'))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'Verify your contact address before enabling TFA',
			}));

		expect(updateOne).not.toHaveBeenCalled();
	});
});
