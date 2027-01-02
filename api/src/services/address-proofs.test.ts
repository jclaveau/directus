import { useEnv } from '@directus/env';
import {
	ForbiddenError,
	HitRateLimitError,
	InvalidCredentialsError,
	InvalidOtpError,
	InvalidPayloadError,
	ReauthenticationRequiredError,
	ServiceUnavailableError,
} from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import { oneLine } from '@directus/utils';
import { FailedValidationError } from '@directus/validation';
import jwt from 'jsonwebtoken';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import {
	AccountLoginRequiredError,
	AddressOnOtherAccountError,
} from '../auth/utils/address-errors.js';
import {
	joinProofIdentity,
	releaseAddress,
	writeProvenAddress,
} from './proven-addresses.js';
import getDatabase from '../database/index.js';
import { useLogger } from '../logger/index.js';
import { AddressProofsService } from './address-proofs.js';
import { recordAuthEvents } from './auth-events.js';
import { AuthenticationService } from './authentication.js';
import { MailService } from './mail/index.js';
import { SettingsService } from './settings.js';
import {
	AddressVerifiedOnOtherAccountError,
	AddressVerifiedOnThisAccountError,
} from './user-emails.js';
import { UsersService } from './users.js';

vi.mock('../../src/database/index', () => {
	return {
		default: vi.fn(),
		getDatabaseForAccountability: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('postgres'),
	};
});

vi.mock('./mail', () => {
	const MailService = vi.fn();
	MailService.prototype.send = vi.fn().mockImplementation(() => Promise.resolve());

	return { MailService };
});

vi.mock('@directus/env', () => {
	return {
		useEnv: vi.fn().mockReturnValue({
			AUTH_PROVIDERS: ['google', 'email'],
			AUTH_EMAIL_PROTOCOL: 'password',
			AUTH_GITHUB_ALLOW_PUBLIC_REGISTRATION: false,
			EMAIL_TEMPLATES_PATH: './templates',
			EMAIL_VERIFICATION_TOKEN_TTL: '7d',
			PUBLIC_URL: 'http://localhost:8055',
			REAUTHENTICATION_TTL: '5m',
			ACCOUNT_ATTEMPTS_WINDOW: '1h',
			SECRET: 'test-secret-of-32-characters-long',
			USER_IDENTITY_VERIFY_URL_ALLOW_LIST: [
				'https://app.example.com/verify-email',
			],
			USER_VERIFY_EMAIL_URL: 'https://front.example.com/verify-email',
		}),
	};
});

vi.mock('../auth.js', () => {
	return {
		findAuthProvider: vi.fn(),
		getAuthProvider: vi.fn(),
	};
});

// Only the providers a message names are read there
vi.mock('../auth/auth-providers.js', () => {
	return { findProviderNameByKind: vi.fn((identityKind) => identityKind) };
});

vi.mock('./proven-addresses.js', async (importOriginal) => {
	return {
		...await importOriginal<object>(),
		writeProvenAddress: vi.fn(),
		releaseAddress: vi.fn(),
		joinProofIdentity: vi.fn(),
	};
});

vi.mock('./auth-events.js', async (importOriginal) => {
	return {
		...await importOriginal<object>(),
		recordAuthEvents: vi.fn(),
	};
});

const schema = new SchemaBuilder()
	.collection('directus_users', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('status').string();
		c.field('password').string();
	})
	.collection('directus_user_emails', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('address').string();
	})
	.build();

const db = knex.default({ client: MockClient, dialect: 'pg' });
const tracker = createTracker(db);

afterEach(() => {
	tracker.reset();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

test('reads the database itself when given none', () => {
	vi.mocked(getDatabase).mockReturnValueOnce(db);

	expect({ ...new AddressProofsService({ schema }) })
		.toStrictEqual({ knex: db, schema, accountability: null });
});

describe('mailAddressVerification (179.1 A)', () => {
	test(oneLine`
		mails the USER_VERIFY_EMAIL_URL link of
		a free address, writing no row
	`, async () => {
		vi.useFakeTimers({ now: 1_764_460_800_123, toFake: ['Date'] });

		onTestFinished(() => {
			vi.useRealTimers();
		});

		tracker.on.select('"directus_user_emails"').response(undefined);

		tracker.on.select('"directus_users"').response({ language: null });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: null } as any);

		const signToken = vi.spyOn(jwt, 'sign')
			.mockReturnValue('verify-token' as any);

		await new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-ada', 'ada@example.com', null);

		expect(signToken.mock.calls).toStrictEqual([[
			{
				user: 'user-ada',
				address: 'ada@example.com',
				flow: 'add',
				scope: 'email-verification',
				// 180.2 A: to the millisecond
				iat: 1_764_460_800.123,
			},
			'test-secret-of-32-characters-long',
			{ expiresIn: '7d', issuer: 'directus' },
		]]);

		expect(vi.mocked(MailService).mock.calls)
			.toStrictEqual([[{ knex: db, schema, accountability: null }]]);

		expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
			to: 'ada@example.com',
			template: {
				name: 'address-verification',
				language: 'en',
				data: {
					url: 'https://front.example.com/verify-email?token=verify-token',
				},
				codedSubject: 'Verify your email address',
			},
		}]]);

		expect(tracker.history.insert).toStrictEqual([]);
	});

	test('mails the own unverified address again, by the url given', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-work',
			user: 'user-ada',
			address: 'ada@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response(undefined);

		tracker.on.select('"directus_users"').response({ language: null });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValue('verify-token' as any);

		await new AddressProofsService({ knex: db, schema }).mailAddressVerification(
			'user-ada',
			'ada@example.com',
			'https://app.example.com/verify-email',
		);

		expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
			to: 'ada@example.com',
			template: {
				name: 'address-verification',
				language: 'en',
				data: {
					url: 'https://app.example.com/verify-email?token=verify-token',
				},
				codedSubject: 'Verify your email address',
			},
		}]]);
	});

	test(oneLine`
		takes USER_VERIFY_EMAIL_URL off the allow
		list as the url given
	`, async () => {
		tracker.on.select('"directus_user_emails"').response(undefined);

		tracker.on.select('"directus_users"').response({ language: null });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValue('verify-token' as any);

		await new AddressProofsService({ knex: db, schema }).mailAddressVerification(
			'user-ada',
			'ada@example.com',
			'https://front.example.com/verify-email',
		);

		expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
			to: 'ada@example.com',
			template: {
				name: 'address-verification',
				language: 'en',
				data: {
					url: 'https://front.example.com/verify-email?token=verify-token',
				},
				codedSubject: 'Verify your email address',
			},
		}]]);
	});

	test('the own unverified address asks for no fresh proof (20 A)', async () => {
		tracker.on.select('"directus_sessions"').response(undefined);

		tracker.on.select('"directus_user_emails"').response({
			id: 'email-work',
			user: 'user-ada',
			address: 'ada@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response(undefined);

		tracker.on.select('"directus_users"').response({ language: null });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValue('verify-token' as any);

		await new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada', session: 'session-ada' } as any,
		}).mailAddressVerification('user-ada', 'ada@example.com', null);

		expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
			to: 'ada@example.com',
			template: {
				name: 'address-verification',
				language: 'en',
				data: {
					url: 'https://front.example.com/verify-email?token=verify-token',
				},
				codedSubject: 'Verify your email address',
			},
		}]]);
	});

	test('mails the French text to an account saved in French (3 A)', async () => {
		tracker.on.select('"directus_user_emails"').response(undefined);
		tracker.on.select('"directus_users"').response({ language: 'fr-FR' });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValue('verify-token' as any);

		await new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-ada', 'ada@example.com', null);

		expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
			to: 'ada@example.com',
			template: {
				name: 'address-verification',
				language: 'fr',
				data: {
					url: 'https://front.example.com/verify-email?token=verify-token',
				},
				codedSubject: 'Vérifiez votre adresse e-mail',
			},
		}]]);
	});

	test('mails all in en over a custom template in en only (3 A)', async () => {
		const testEnv = vi.mocked(useEnv)();

		const customTemplatesPath = mkdtempSync(
			path.join(tmpdir(), 'mail-templates-'),
		);

		writeFileSync(
			path.join(customTemplatesPath, 'address-verification.liquid'),
			'Verify {{ url }}',
		);

		testEnv['EMAIL_TEMPLATES_PATH'] = customTemplatesPath;

		onTestFinished(() => {
			testEnv['EMAIL_TEMPLATES_PATH'] = './templates';
			rmSync(customTemplatesPath, { recursive: true });
		});

		tracker.on.select('"directus_user_emails"').response(undefined);
		tracker.on.select('"directus_users"').response({ language: 'fr-FR' });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValue('verify-token' as any);

		await new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-ada', 'ada@example.com', null);

		expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([[{
			to: 'ada@example.com',
			template: {
				name: 'address-verification',
				language: 'en',
				data: {
					url: 'https://front.example.com/verify-email?token=verify-token',
				},
				codedSubject: 'Verify your email address',
			},
		}]]);
	});

	test('a session that proved nothing lately is refused (157 A)', async () => {
		tracker.on.select('"directus_sessions"').response(undefined);

		tracker.on.select('"directus_user_emails"').response({
			id: 'email-work',
			user: 'user-bob',
			address: 'ada@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response(undefined);

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada', session: 'session-ada' } as any,
		}).mailAddressVerification('user-ada', 'ada@example.com', null))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([]);
	});

	test('a verification_url the allow list lacks is refused (132 A)', async () => {
		await expect(new AddressProofsService({ knex: db, schema })
			.mailAddressVerification(
				'user-ada',
				'ada@example.com',
				'https://evil.example.com/verify-email',
			)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'URL "https://evil.example.com/verify-email" can\'t be used to'
				+ ' verify addresses',
		}));

		expect(tracker.history.select).toStrictEqual([]);
	});

	test('an address that is no email is refused', async () => {
		await expect(new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-ada', 'not-an-email', null))
			.rejects.toStrictEqual(new FailedValidationError({
				field: 'address',
				type: 'email',
				path: [],
			}));

		expect(tracker.history.select).toStrictEqual([]);
	});

	test('an address the account verified is refused (153 A)', async () => {
		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: null } as any);

		tracker.on.select('"directus_user_emails"').response({
			id: 'email-work',
			user: 'user-ada',
			address: 'ada@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response({ id: 'proof-mail' });

		await expect(new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-ada', 'Ada@Example.com', null))
			.rejects.toStrictEqual(new AddressVerifiedOnThisAccountError({
				collection: 'directus_user_emails',
				field: 'address',
				value: 'Ada@Example.com',
			}));

		expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([]);
	});

	test('an address another account verified is refused (153 A)', async () => {
		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: null } as any);

		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response({ id: 'proof-mail' });

		await expect(new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-ada', 'bob@example.com', null))
			.rejects.toStrictEqual(new AddressVerifiedOnOtherAccountError({
				collection: 'directus_user_emails',
				field: 'address',
				value: 'bob@example.com',
			}));

		expect(vi.mocked(MailService.prototype.send).mock.calls).toStrictEqual([]);
	});

	test('past auth_login_attempts the mail is refused (20 A)', async () => {
		vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

		onTestFinished(() => {
			vi.useRealTimers();
		});

		tracker.on.select('"directus_user_emails"').response(undefined);

		tracker.on.select('"directus_users"').response({ language: null });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: 1 } as any);

		await new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-limited', 'ada@example.com', null);

		await expect(new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-limited', 'ada@example.org', null))
			.rejects.toStrictEqual(new HitRateLimitError({
				limit: 1,
				reset: new Date(1_764_464_400_000),
			}));

		expect(vi.mocked(MailService.prototype.send).mock.calls.length).toBe(1);
	});

	test('asking for a held address spends an ask too (312 A)', async () => {
		vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

		onTestFinished(() => {
			vi.useRealTimers();
		});

		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response({ id: 'proof-mail' });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: 1 } as any);

		await expect(new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-guessing', 'bob@example.com', null))
			.rejects.toStrictEqual(new AddressVerifiedOnOtherAccountError({
				collection: 'directus_user_emails',
				field: 'address',
				value: 'bob@example.com',
			}));

		await expect(new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-guessing', 'bob@example.com', null))
			.rejects.toStrictEqual(new HitRateLimitError({
				limit: 1,
				reset: new Date(1_764_464_400_000),
			}));
	});

	test('a mail that fails answers 503 and is logged (151 A)', async () => {
		tracker.on.select('"directus_user_emails"').response(undefined);

		tracker.on.select('"directus_users"').response({ language: null });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: null } as any);

		const mailError = new Error('SMTP down');

		vi.mocked(MailService.prototype.send).mockRejectedValueOnce(mailError);

		const logError = vi.spyOn(useLogger(), 'error').mockReturnValue();

		await expect(new AddressProofsService({ knex: db, schema })
			.mailAddressVerification('user-ada', 'ada@example.com', null))
			.rejects.toStrictEqual(new ServiceUnavailableError({
				service: 'email',
				reason: 'Could not send the verification mail',
			}));

		expect(logError.mock.calls).toStrictEqual([
			[mailError, 'Could not send address verification mail'],
		]);
	});
});

describe('verifyAddress (185 A)', () => {
	test('writes the address asked, verified, on the session\'s account', async () => {
		tracker.on.select('"directus_user_emails"').response(undefined);
		tracker.on.select('"directus_auth_events"').response(undefined);
		tracker.on.select('"directus_users"').response(undefined);

		const updateUser = vi.spyOn(UsersService.prototype, 'updateOne')
			.mockResolvedValue('user-ada');

		await new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada', ip: '203.0.113.7' } as any,
		}).verifyAddress(jwt.sign({
			user: 'user-ada',
			address: 'ada@example.com',
			flow: 'add',
			scope: 'email-verification',
			iat: 1_764_460_800.123,
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-ada', ip: '203.0.113.7' },
					bypassEmitAction: expect.any(Function),
				},
				'user-ada',
				'ada@example.com',
				'mail-link',
			],
		]);

		// 180.2 A: a removal is looked for since the mail, to the millisecond
		expect(tracker.history.select).toMatchObject([
			{
				sql: 'select * from "directus_user_emails"'
					+ ' where LOWER("address") = LOWER($1) limit $2',
				bindings: ['ada@example.com', 1],
			},
			{
				sql: 'select "id" from "directus_auth_events"'
					+ ' where "event" = $1 and "from_user" = $2 and "date_created" > $3'
					+ ' and LOWER("address") = LOWER($4) limit $5',
				bindings: [
					'address_remove',
					'user-ada',
					new Date(1_764_460_800_123),
					'ada@example.com',
					1,
				],
			},
			{
				sql: 'select "id" from "directus_users"'
					+ ' where "id" = $1 and "status" = $2 limit $3',
				bindings: ['user-ada', 'unverified', 1],
			},
		]);

		expect(updateUser.mock.calls).toStrictEqual([]);
	});

	test('a sign-up link with the password activates the account', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-ada',
			user: 'user-ada',
			address: 'ada@example.org',
		});

		tracker.on.select('select "status" from "directus_users"')
			.response({ status: 'unverified' });

		tracker.on.select('select "id" from "directus_users"')
			.response({ id: 'user-ada' });

		const verifyPassword = vi
			.spyOn(AuthenticationService.prototype, 'verifyPasswordAndOtp')
			.mockResolvedValue(undefined as any);

		const updateUser = vi.spyOn(UsersService.prototype, 'updateOne')
			.mockResolvedValue('user-ada');

		await new AddressProofsService({ knex: db, schema })
			.verifyAddress(
				jwt.sign({
					user: 'user-ada',
					address: 'ada@example.org',
					flow: 'sign-up',
					scope: 'email-verification',
				}, 'test-secret-of-32-characters-long', { issuer: 'directus' }),
				'pw-ada',
				'123456',
			);

		expect(verifyPassword.mock.calls).toStrictEqual([
			['user-ada', 'pw-ada', '123456'],
		]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-ada', ip: null },
					bypassEmitAction: expect.any(Function),
				},
				'user-ada',
				'ada@example.org',
				'mail-link',
			],
		]);

		expect(updateUser.mock.calls)
			.toStrictEqual([[
				'user-ada',
				{ status: 'active' },
				{ bypassEmitAction: expect.any(Function) },
			]]);

		expect(updateUser.mock.contexts[0]).toMatchObject({ accountability: null });
	});

	// 180.1 A: writeProvenAddress finds the mail-link identity the first wrote
	test('a second click on the link succeeds again (180.1 A)', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-ada',
			user: 'user-ada',
			address: 'ada@example.org',
		});

		tracker.on.select('"directus_users"').response(undefined);

		vi.spyOn(UsersService.prototype, 'updateOne').mockResolvedValue('user-ada');

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada' } as any,
		}).verifyAddress(jwt.sign({
			user: 'user-ada',
			address: 'ada@example.org',
			flow: 'sign-up',
			scope: 'email-verification',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.resolves.toBe(undefined);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-ada', ip: null },
					bypassEmitAction: expect.any(Function),
				},
				'user-ada',
				'ada@example.org',
				'mail-link',
			],
		]);

		expect(vi.mocked(UsersService.prototype.updateOne).mock.calls)
			.toStrictEqual([]);
	});

	test('a token of another scope is refused', async () => {
		await expect(new AddressProofsService({ knex: db, schema })
			.verifyAddress(jwt.sign(
				{ email: 'ada@example.org', scope: 'password-reset' },
				'test-secret-of-32-characters-long',
				{ issuer: 'directus' },
			), 'pw-ada')).rejects.toStrictEqual(new ForbiddenError({
			reason: 'Not an email verification token',
		}));

		expect(tracker.history.select).toStrictEqual([]);
	});

	test('without its session or password the providers are told', async () => {
		tracker.on.select('"directus_user_identities"')
			.response([{ kind: 'google' }]);

		tracker.on.select('"directus_users"').response({ password: 'hashed' });

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-bob' } as any,
		}).verifyAddress(jwt.sign({
			user: 'user-ada',
			address: 'ada@example.com',
			flow: 'add',
			scope: 'email-verification',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new AccountLoginRequiredError({
				providers: ['google', 'email'],
			}));

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([]);
	});

	test('a suspended account is refused before its password', async () => {
		tracker.on.select('"directus_users"').response({ status: 'suspended' });

		const verifyPassword = vi
			.spyOn(AuthenticationService.prototype, 'verifyPasswordAndOtp')
			.mockResolvedValue(undefined as any);

		await expect(new AddressProofsService({ knex: db, schema })
			.verifyAddress(jwt.sign({
				user: 'user-ada',
				address: 'ada@example.com',
				flow: 'add',
				scope: 'email-verification',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), 'pw-ada'))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(verifyPassword.mock.calls).toStrictEqual([]);
	});

	test('a deleted account is refused', async () => {
		tracker.on.select('"directus_users"').response(undefined);

		await expect(new AddressProofsService({ knex: db, schema })
			.verifyAddress(jwt.sign({
				user: 'user-gone',
				address: 'ada@example.com',
				flow: 'add',
				scope: 'email-verification',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), 'pw-ada'))
			.rejects.toStrictEqual(new InvalidCredentialsError());
	});

	test('an address removed since the mail is refused (180.2 A)', async () => {
		tracker.on.select('"directus_user_emails"').response(undefined);
		tracker.on.select('"directus_auth_events"').response({ id: 7 });

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada' } as any,
		}).verifyAddress(jwt.sign({
			user: 'user-ada',
			address: 'ada@example.com',
			flow: 'add',
			scope: 'email-verification',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: '"ada@example.com" was removed from your account after this mail'
					+ ' was sent. Add it again to get a new link',
			}));

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([]);
	});

	test('a sign-up link whose address is gone is refused', async () => {
		tracker.on.select('"directus_user_emails"').response(undefined);
		tracker.on.select('"directus_auth_events"').response(undefined);

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada' } as any,
		}).verifyAddress(jwt.sign({
			user: 'user-ada',
			address: 'ada@example.org',
			flow: 'sign-up',
			scope: 'email-verification',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'Invalid verification code',
			}));

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([]);
	});

	test('an address another account verified since offers nothing', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'Bob@Example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response({ id: 'proof-mail' });

		tracker.on.select('"directus_user_identities"')
			.response([{ kind: 'google' }]);

		tracker.on.select('"directus_users"').response({ password: null });

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada' } as any,
		}).verifyAddress(jwt.sign({
			user: 'user-ada',
			address: 'bob@example.com',
			flow: 'add',
			scope: 'email-verification',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new AddressOnOtherAccountError({
				address: 'Bob@Example.com',
				providers: ['google'],
			}));

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([]);
	});

	test('a sign-up link never claims an unverified address', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('"directus_user_identities"').response([]);
		tracker.on.select('"directus_users"').response({ password: 'hashed' });

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada' } as any,
		}).verifyAddress(jwt.sign({
			user: 'user-ada',
			address: 'bob@example.com',
			flow: 'sign-up',
			scope: 'email-verification',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new AddressOnOtherAccountError({
				address: 'bob@example.com',
				providers: ['email'],
			}));
	});

	test('an old link of a removed address claims nothing (180.2 A)', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'ada@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response(undefined);

		tracker.on.select('"directus_auth_events"').response({ id: 7 });
		tracker.on.select('"directus_user_identities"').response([]);
		tracker.on.select('"directus_users"').response({ password: 'hashed' });

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada' } as any,
		}).verifyAddress(jwt.sign({
			user: 'user-ada',
			address: 'ada@example.com',
			flow: 'add',
			scope: 'email-verification',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: '"ada@example.com" was removed from your account after this mail'
					+ ' was sent. Add it again to get a new link',
			}));

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([]);
	});

	test('an add link claims an address held unverified (173.1 A)', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response(undefined);

		tracker.on.select('"directus_auth_events"').response(undefined);
		tracker.on.select('"directus_user_identities"').response([]);
		tracker.on.select('"directus_users"').response({ password: 'hashed' });

		const mailedToken = jwt.sign({
			user: 'user-ada',
			address: 'bob@example.com',
			flow: 'add',
			scope: 'email-verification',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' });

		const signToken = vi.spyOn(jwt, 'sign')
			.mockReturnValue('proof-token' as any);

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada' } as any,
		}).verifyAddress(mailedToken, null))
			.rejects.toStrictEqual(new AddressOnOtherAccountError({
				address: 'bob@example.com',
				providers: ['email'],
				canRegister: false,
				proof: 'proof-token',
			}));

		expect(signToken.mock.calls).toStrictEqual([[
			{
				address: 'bob@example.com',
				providers: ['email'],
				takeBackTo: 'user-ada',
				canRegister: false,
				scope: 'address-proof',
			},
			'test-secret-of-32-characters-long',
			{ expiresIn: '5m', issuer: 'directus' },
		]]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([]);
	});

	// 193 A: the password just proved the account; no session is left to take back
	test('a logged-out add link takes back an address held unverified', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response(undefined);

		tracker.on.select('select "status" from "directus_users"')
			.response({ status: 'active' });

		tracker.on.select('"directus_users"').response({ password: 'hashed' });
		tracker.on.select('"directus_user_identities"').response([]);
		tracker.on.select('"directus_auth_events"').response(undefined);

		const verifyPassword = vi
			.spyOn(AuthenticationService.prototype, 'verifyPasswordAndOtp')
			.mockResolvedValue(undefined as any);

		await new AddressProofsService({ knex: db, schema })
			.verifyAddress(jwt.sign({
				user: 'user-ada',
				address: 'bob@example.com',
				flow: 'add',
				scope: 'email-verification',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), 'pw-ada');

		expect(verifyPassword.mock.calls).toStrictEqual([
			['user-ada', 'pw-ada', undefined],
		]);

		expect(vi.mocked(releaseAddress).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-ada', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			{
				id: 'email-bob',
				user: 'user-bob',
				address: 'bob@example.com',
			},
		]]);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-ada', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'address_take_back',
				address: 'bob@example.com',
				from_user: 'user-bob',
				to_user: 'user-ada',
			}],
		]]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-ada', ip: null },
					bypassEmitAction: expect.any(Function),
				},
				'user-ada',
				'bob@example.com',
				'mail-link',
			],
		]);
	});
});

describe('verifyProvenAddress (173.1 A)', () => {
	test('the password verifies the address and joins the identity', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('select "status" from "directus_users"')
			.response({ status: 'active' });

		tracker.on.select('select "id" from "directus_users"').response(undefined);

		const verifyPassword = vi
			.spyOn(AuthenticationService.prototype, 'verifyPasswordAndOtp')
			.mockResolvedValue(undefined as any);

		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-bob');
		vi.mocked(joinProofIdentity).mockResolvedValueOnce(true);

		await new AddressProofsService({ knex: db, schema })
			.verifyProvenAddress(jwt.sign({
				address: 'bob@example.com',
				providers: ['email'],
				canRegister: true,
				identity: { kind: 'google', value: 'g-bob' },
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), 'pw-bob');

		expect(verifyPassword.mock.calls).toStrictEqual([
			['user-bob', 'pw-bob', undefined],
		]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-bob', ip: null },
					bypassEmitAction: expect.any(Function),
				},
				'user-bob',
				'bob@example.com',
				'google',
			],
		]);

		expect(vi.mocked(joinProofIdentity).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-bob', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			'user-bob',
			{ kind: 'google', value: 'g-bob' },
			'email-bob',
		]]);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-bob', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'identity_link',
				address: 'bob@example.com',
				to_user: 'user-bob',
			}],
		]]);
	});

	test('records no login the account holds already (431 A)', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('select "status" from "directus_users"')
			.response({ status: 'active' });

		tracker.on.select('select "id" from "directus_users"').response(undefined);

		vi.spyOn(AuthenticationService.prototype, 'verifyPasswordAndOtp')
			.mockResolvedValue(undefined as any);

		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-bob');
		vi.mocked(joinProofIdentity).mockResolvedValueOnce(false);

		await new AddressProofsService({ knex: db, schema })
			.verifyProvenAddress(jwt.sign({
				address: 'bob@example.com',
				providers: ['email'],
				canRegister: true,
				identity: { kind: 'google', value: 'g-bob' },
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), 'pw-bob');

		expect(vi.mocked(joinProofIdentity)).toHaveBeenCalledTimes(1);
		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([]);
	});

	test('the account\'s fresh session verifies, joining no identity', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('"directus_sessions"').response({ token: 'session-bob' });

		tracker.on.select('select "id" from "directus_users"')
			.response({ id: 'user-bob' });

		const updateUser = vi.spyOn(UsersService.prototype, 'updateOne')
			.mockResolvedValue('user-bob');

		await new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-bob', session: 'session-bob' } as any,
		}).verifyProvenAddress(jwt.sign({
			address: 'bob@example.com',
			providers: ['email'],
			takeBackTo: 'user-ada',
			canRegister: false,
			scope: 'address-proof',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-bob', ip: null },
					bypassEmitAction: expect.any(Function),
				},
				'user-bob',
				'bob@example.com',
				'mail-link',
			],
		]);

		expect(updateUser.mock.calls)
			.toStrictEqual([[
				'user-bob',
				{ status: 'active' },
				{ bypassEmitAction: expect.any(Function) },
			]]);

		expect(vi.mocked(joinProofIdentity).mock.calls).toStrictEqual([]);
		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([]);
	});

	test('an account with TFA sends its OTP beside its password (462 A)', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('select "status" from "directus_users"')
			.response({ status: 'active' });

		const verifyPasswordAndOtp = vi
			.spyOn(AuthenticationService.prototype, 'verifyPasswordAndOtp')
			.mockRejectedValue(new InvalidOtpError());

		const bobProof = jwt.sign({
			address: 'bob@example.com',
			providers: ['email'],
			canRegister: false,
			scope: 'address-proof',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' });

		await expect(new AddressProofsService({ knex: db, schema })
			.verifyProvenAddress(bobProof, 'pw-bob', '000000'))
			.rejects.toStrictEqual(new InvalidOtpError());

		expect(verifyPasswordAndOtp.mock.calls).toStrictEqual([
			['user-bob', 'pw-bob', '000000'],
		]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([]);
	});

	test('a wrong password is refused in the account\'s own session', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		const verifyPassword = vi
			.spyOn(AuthenticationService.prototype, 'verifyPasswordAndOtp')
			.mockRejectedValue(new InvalidCredentialsError());

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-bob', session: 'session-bob' } as any,
		}).verifyProvenAddress(
			jwt.sign({
				address: 'bob@example.com',
				providers: ['email'],
				canRegister: false,
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }),
			'pw-wrong',
			'000000',
		))
			.rejects.toStrictEqual(new InvalidCredentialsError());

		expect(verifyPassword.mock.calls).toStrictEqual([
			['user-bob', 'pw-wrong', '000000'],
		]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([]);
	});

	test('the account\'s stale session is refused (157 A)', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('"directus_sessions"').response(undefined);

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-bob', session: 'session-bob' } as any,
		}).verifyProvenAddress(jwt.sign({
			address: 'bob@example.com',
			providers: ['email'],
			canRegister: false,
			scope: 'address-proof',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([]);
	});

	test('nobody logged in is told the account\'s providers', async () => {
		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'bob@example.com',
		});

		tracker.on.select('"directus_user_identities"').response([]);
		tracker.on.select('"directus_users"').response({ password: 'hashed' });

		await expect(new AddressProofsService({ knex: db, schema })
			.verifyProvenAddress(jwt.sign({
				address: 'bob@example.com',
				providers: ['email'],
				canRegister: false,
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new AccountLoginRequiredError({
				providers: ['email'],
			}));
	});

	test('an address no account holds any more is refused', async () => {
		tracker.on.select('"directus_user_emails"').response(undefined);

		await expect(new AddressProofsService({ knex: db, schema })
			.verifyProvenAddress(jwt.sign({
				address: 'bob@example.com',
				providers: ['email'],
				canRegister: false,
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), 'pw-bob'))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'No account holds "bob@example.com" any more',
			}));
	});

	test('a token of another scope is refused', async () => {
		await expect(new AddressProofsService({ knex: db, schema })
			.verifyProvenAddress(jwt.sign(
				{ address: 'bob@example.com', scope: 'email-verification' },
				'test-secret-of-32-characters-long',
				{ issuer: 'directus' },
			), 'pw-bob')).rejects.toStrictEqual(new ForbiddenError({
			reason: 'Not an address proof token',
		}));

		expect(tracker.history.select).toStrictEqual([]);
	});
});

describe('registerProvenAddress (173.1 A, 187 A)', () => {
	test('an SSO proof opens an account taking the held address', async () => {
		vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValue({
			public_registration: true,
			public_registration_role: 'role-member',
			public_registration_email_filter: null,
		} as any);

		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'ada@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response(undefined);

		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-new');

		const createUser = vi.spyOn(UsersService.prototype, 'createOne')
			.mockResolvedValue('user-new');

		await expect(new AddressProofsService({ knex: db, schema })
			.registerProvenAddress(jwt.sign({
				address: 'ada@example.com',
				providers: ['email'],
				canRegister: true,
				identity: {
					kind: 'google',
					value: 'g-ada',
					account: { first_name: 'Ada', role: 'role-hook' },
				},
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', {
				issuer: 'directus',
			}), null, '203.0.113.7'))
			.resolves.toBe('user-new');

		// Locked: an SSO login proving it meanwhile waits, its identity is kept
		expect(tracker.history.select.map(({ sql }) => sql)).toContain(
			'select * from "directus_user_emails"'
			+ ' where LOWER("address") = LOWER($1) limit $2 for update',
		);

		expect(vi.mocked(releaseAddress).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				bypassEmitAction: expect.any(Function),
			},
			{
				id: 'email-bob',
				user: 'user-bob',
				address: 'ada@example.com',
			},
		]]);

		// The `auth.create` hook's role wins over the setting's
		expect(createUser.mock.calls).toStrictEqual([[{
			role: 'role-hook',
			status: 'active',
			first_name: 'Ada',
			emails: [{ address: 'ada@example.com', contact: true }],
		}, { bypassEmitAction: expect.any(Function) }]]);

		expect(createUser.mock.contexts[0]).toMatchObject({ accountability: null });

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-new', ip: '203.0.113.7' },
					bypassEmitAction: expect.any(Function),
				},
				'user-new',
				'ada@example.com',
				'google',
			],
		]);

		expect(vi.mocked(joinProofIdentity).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				bypassEmitAction: expect.any(Function),
			},
			'user-new',
			{
				kind: 'google',
				value: 'g-ada',
				account: { first_name: 'Ada', role: 'role-hook' },
			},
			'email-new',
		]]);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-new', ip: '203.0.113.7' },
				bypassEmitAction: expect.any(Function),
			},
			[
				{
					event: 'address_register',
					address: 'ada@example.com',
					to_user: 'user-new',
				},
				{
					event: 'address_take_back',
					address: 'ada@example.com',
					from_user: 'user-bob',
					to_user: 'user-new',
				},
			],
		]]);
	});

	test('a password opens an account for an address freed since', async () => {
		vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValue({
			public_registration: true,
			public_registration_role: null,
			public_registration_email_filter: { email: { _ends_with: '@example.com' } },
		} as any);

		tracker.on.select('"directus_user_emails"').response(undefined);

		const createUser = vi.spyOn(UsersService.prototype, 'createOne')
			.mockResolvedValue('user-new');

		await expect(new AddressProofsService({ knex: db, schema })
			.registerProvenAddress(jwt.sign({
				address: 'ada@example.com',
				providers: ['email'],
				canRegister: true,
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), 'pw-ada'))
			.resolves.toBe('user-new');

		expect(createUser.mock.calls).toStrictEqual([[{
			role: null,
			status: 'active',
			password: 'pw-ada',
			emails: [{ address: 'ada@example.com', contact: true }],
		}, { bypassEmitAction: expect.any(Function) }]]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-new', ip: null },
					bypassEmitAction: expect.any(Function),
				},
				'user-new',
				'ada@example.com',
				'mail-link',
			],
		]);

		expect(vi.mocked(releaseAddress).mock.calls).toStrictEqual([]);
		expect(vi.mocked(joinProofIdentity).mock.calls).toStrictEqual([]);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-new', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'address_register',
				address: 'ada@example.com',
				to_user: 'user-new',
			}],
		]]);
	});

	test('a proof that offered no new account is refused', async () => {
		await expect(new AddressProofsService({ knex: db, schema })
			.registerProvenAddress(jwt.sign({
				address: 'ada@example.com',
				providers: ['email'],
				canRegister: false,
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), 'pw-ada'))
			.rejects.toStrictEqual(new ForbiddenError({ reason: 'Invalid payload' }));
	});

	test('a provider closed to registration since is refused', async () => {
		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ public_registration: true } as any);

		await expect(new AddressProofsService({ knex: db, schema })
			.registerProvenAddress(jwt.sign({
				address: 'ada@example.com',
				providers: ['email'],
				canRegister: true,
				identity: { kind: 'github', value: 'gh-ada' },
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new ForbiddenError({
				reason: 'Public registration is disabled',
			}));
	});

	test('neither a password nor an identity is refused', async () => {
		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ public_registration: true } as any);

		await expect(new AddressProofsService({ knex: db, schema })
			.registerProvenAddress(jwt.sign({
				address: 'ada@example.com',
				providers: ['email'],
				canRegister: true,
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), null))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'A new account without an external provider needs a "password"',
			}));
	});

	test('an address verified since the proof is refused', async () => {
		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ public_registration: true } as any);

		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'ada@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response({ id: 'proof-mail' });

		tracker.on.select('"directus_user_identities"').response([]);
		tracker.on.select('"directus_users"').response({ password: 'hashed' });

		const createUser = vi.spyOn(UsersService.prototype, 'createOne')
			.mockResolvedValue('user-new');

		await expect(new AddressProofsService({ knex: db, schema })
			.registerProvenAddress(jwt.sign({
				address: 'ada@example.com',
				providers: ['email'],
				canRegister: true,
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' }), 'pw-ada'))
			.rejects.toStrictEqual(new AddressOnOtherAccountError({
				address: 'ada@example.com',
				providers: ['email'],
			}));

		expect(createUser.mock.calls).toStrictEqual([]);
		expect(vi.mocked(releaseAddress).mock.calls).toStrictEqual([]);
	});
});

describe('takeBackUnverifiedAddress (173.1 A)', () => {
	test('takes the unverified address off the other account', async () => {
		tracker.on.select('"directus_sessions"').response({ token: 'session-ada' });

		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'ada@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response(undefined);

		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-new');
		vi.mocked(joinProofIdentity).mockResolvedValueOnce(true);

		await new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada', session: 'session-ada' } as any,
		}).takeBackUnverifiedAddress(jwt.sign({
			address: 'ada@example.com',
			providers: ['email'],
			takeBackTo: 'user-ada',
			canRegister: false,
			identity: { kind: 'google', value: 'g-ada' },
			scope: 'address-proof',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }));

		// Locked: an SSO login proving it meanwhile waits, its identity is kept
		expect(tracker.history.select.map(({ sql }) => sql)).toContain(
			'select * from "directus_user_emails"'
			+ ' where LOWER("address") = LOWER($1) limit $2 for update',
		);

		expect(vi.mocked(releaseAddress).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-ada', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			{
				id: 'email-bob',
				user: 'user-bob',
				address: 'ada@example.com',
			},
		]]);

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-ada', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			[{
				event: 'address_take_back',
				address: 'ada@example.com',
				from_user: 'user-bob',
				to_user: 'user-ada',
			}],
		], [
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-ada', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			// 431 A: the login joins the account with the address
			[{
				event: 'identity_link',
				address: 'ada@example.com',
				to_user: 'user-ada',
			}],
		]]);

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-ada', ip: null },
					bypassEmitAction: expect.any(Function),
				},
				'user-ada',
				'ada@example.com',
				'google',
			],
		]);

		expect(vi.mocked(joinProofIdentity).mock.calls).toStrictEqual([[
			{
				knex: expect.any(Function),
				schema,
				requester: { user: 'user-ada', ip: null },
				bypassEmitAction: expect.any(Function),
			},
			'user-ada',
			{ kind: 'google', value: 'g-ada' },
			'email-new',
		]]);
	});

	test('records no login the account holds already (431 A)', async () => {
		tracker.on.select('"directus_sessions"').response({ token: 'session-ada' });
		tracker.on.select('"directus_user_emails"').response(undefined);

		vi.mocked(writeProvenAddress).mockResolvedValueOnce('email-new');
		vi.mocked(joinProofIdentity).mockResolvedValueOnce(false);

		await new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada', session: 'session-ada' } as any,
		}).takeBackUnverifiedAddress(jwt.sign({
			address: 'ada@example.com',
			providers: ['email'],
			takeBackTo: 'user-ada',
			canRegister: false,
			identity: { kind: 'google', value: 'g-ada' },
			scope: 'address-proof',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }));

		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([]);
	});

	test('an address freed since is only written', async () => {
		tracker.on.select('"directus_sessions"').response({ token: 'session-ada' });
		tracker.on.select('"directus_user_emails"').response(undefined);

		await new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada', session: 'session-ada' } as any,
		}).takeBackUnverifiedAddress(jwt.sign({
			address: 'ada@example.com',
			providers: ['email'],
			takeBackTo: 'user-ada',
			canRegister: false,
			scope: 'address-proof',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' }));

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([
			[
				{
					knex: expect.any(Function),
					schema,
					requester: { user: 'user-ada', ip: null },
					bypassEmitAction: expect.any(Function),
				},
				'user-ada',
				'ada@example.com',
				'mail-link',
			],
		]);

		expect(vi.mocked(releaseAddress).mock.calls).toStrictEqual([]);
		expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([]);
		expect(vi.mocked(joinProofIdentity).mock.calls).toStrictEqual([]);
	});

	test('an address the other account verified since is refused', async () => {
		tracker.on.select('"directus_sessions"').response({ token: 'session-ada' });

		tracker.on.select('"directus_user_emails"').response({
			id: 'email-bob',
			user: 'user-bob',
			address: 'ada@example.com',
		});

		tracker.on.select('select "id" from "directus_user_identities"')
			.response({ id: 'proof-mail' });

		tracker.on.select('"directus_user_identities"').response([]);
		tracker.on.select('"directus_users"').response({ password: 'hashed' });

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada', session: 'session-ada' } as any,
		}).takeBackUnverifiedAddress(jwt.sign({
			address: 'ada@example.com',
			providers: ['email'],
			takeBackTo: 'user-ada',
			canRegister: false,
			scope: 'address-proof',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' })))
			.rejects.toStrictEqual(new AddressOnOtherAccountError({
				address: 'ada@example.com',
				providers: ['email'],
			}));

		expect(vi.mocked(writeProvenAddress).mock.calls).toStrictEqual([]);
	});

	test('a proof another account asked is refused', async () => {
		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-bob', session: 'session-bob' } as any,
		}).takeBackUnverifiedAddress(jwt.sign({
			address: 'ada@example.com',
			providers: ['email'],
			takeBackTo: 'user-ada',
			canRegister: false,
			scope: 'address-proof',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' })))
			.rejects.toStrictEqual(new ForbiddenError({
				reason: 'Another account asked to add "ada@example.com"',
			}));
	});

	test('a proof no account asked is refused, nobody logged in', async () => {
		await expect(new AddressProofsService({ knex: db, schema })
			.takeBackUnverifiedAddress(jwt.sign({
				address: 'ada@example.com',
				providers: ['email'],
				canRegister: true,
				scope: 'address-proof',
			}, 'test-secret-of-32-characters-long', { issuer: 'directus' })))
			.rejects.toStrictEqual(new ForbiddenError({
				reason: 'Another account asked to add "ada@example.com"',
			}));
	});

	test('a session that proved nothing lately is refused (157 A)', async () => {
		tracker.on.select('"directus_sessions"').response(undefined);

		await expect(new AddressProofsService({
			knex: db,
			schema,
			accountability: { user: 'user-ada', session: 'session-ada' } as any,
		}).takeBackUnverifiedAddress(jwt.sign({
			address: 'ada@example.com',
			providers: ['email'],
			takeBackTo: 'user-ada',
			canRegister: false,
			scope: 'address-proof',
		}, 'test-secret-of-32-characters-long', { issuer: 'directus' })))
			.rejects.toStrictEqual(new ReauthenticationRequiredError());
	});
});
