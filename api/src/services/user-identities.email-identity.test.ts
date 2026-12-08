import { useEnv } from '@directus/env';
import {
	ForbiddenError,
	HitRateLimitError,
	InvalidPayloadError,
	ServiceUnavailableError,
} from '@directus/errors';
import { SchemaBuilder } from '@directus/schema-builder';
import { oneLine } from '@directus/utils';
import { FailedValidationError } from '@directus/validation';
import jwt from 'jsonwebtoken';
import knex from 'knex';
import { MockClient, createTracker } from 'knex-mock-client';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { useLogger } from '../logger/index.js';
import { verifyJWT } from '../utils/jwt.js';
import {
	ItemsService,
	MailService,
	UserIdentitiesService,
	UsersService,
} from './index.js';
import { SettingsService } from './settings.js';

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
			// `useEnv` merges defaults.ts, so the real one always carries this.
			AUTH_PROVIDERS: ['email'],
			AUTH_EMAIL_PROTOCOL: 'password',
			EMAIL_TEMPLATES_PATH: './templates',
			PUBLIC_URL: 'http://localhost:8055',
			EMAIL_VERIFICATION_TOKEN_TTL: '7d',
			USER_IDENTITY_VERIFY_URL_ALLOW_LIST: [
				'https://app.example.com/verify-identity',
			],
		}),
	};
});

vi.mock('../utils/jwt.js', () => {
	return { verifyJWT: vi.fn() };
});

const schema = new SchemaBuilder()
	.collection('directus_users', (c) => {
		c.field('id').uuid()
			.primary()
			.options({ nullable: false });

		c.field('password').string();
	})
	.collection('directus_user_identities', (c) => {
		c.field('id').uuid()
			.primary();

		c.field('user').uuid();
		c.field('kind').string();
		c.field('value').string();
		c.field('verified').boolean();
		c.field('primary').boolean();
		c.field('date_created').timestamp();
	})
	.build();

const db = knex.default({ client: MockClient });
const tracker = createTracker(db);

const service = new UserIdentitiesService({
	knex: db,
	schema,
});

const superCreateOneSpy = vi.spyOn(ItemsService.prototype, 'createOne')
	.mockResolvedValue('user-id-1');

const superUpdateGroupsSpy = vi.spyOn(ItemsService.prototype, 'updateGroups')
	.mockResolvedValue(['user-id-2']);

const checkUniqueEmailsSpy = vi
	.spyOn(UserIdentitiesService.prototype, 'checkUniqueEmails')
	.mockResolvedValue();

const checkPasswordPolicySpy = vi
	.spyOn(UsersService.prototype as any, 'checkPasswordPolicy')
	.mockResolvedValue(() => vi.fn());

afterEach(() => {
	tracker.reset();
	vi.clearAllMocks();
});

describe('addEmailIdentity (point 6 C)', () => {
	it('adds to a passwordless account, setting none (point 14 B)', async () => {
		tracker.on.select('directus_users').response({ password: null });

		await expect(service.addEmailIdentity(
			'8e2b4c10-5d3a-4f6e-9a7b-000000000093',
			'ada@example.com',
		)).resolves.toBe('user-id-1');

		expect(superCreateOneSpy).toHaveBeenCalledWith({
			user: '8e2b4c10-5d3a-4f6e-9a7b-000000000093',
			kind: 'email',
			value: 'ada@example.com',
			verified: false,
			primary: false,
		});

		expect(checkPasswordPolicySpy).not.toHaveBeenCalled();
		expect(superUpdateGroupsSpy).not.toHaveBeenCalled();
	});

	it('adds an unverified identity, mailing nothing (point 29.1 A)', async () => {
		tracker.on.select('directus_users').response({ password: 'hashed' });

		await expect(service.addEmailIdentity(
			'8e2b4c10-5d3a-4f6e-9a7b-000000000090',
			'ada@example.com',
		)).resolves.toBe('user-id-1');

		expect(checkUniqueEmailsSpy).toHaveBeenCalledWith([{
			user: '8e2b4c10-5d3a-4f6e-9a7b-000000000090',
			value: 'ada@example.com',
		}]);

		expect(superCreateOneSpy).toHaveBeenCalledWith({
			user: '8e2b4c10-5d3a-4f6e-9a7b-000000000090',
			kind: 'email',
			value: 'ada@example.com',
			verified: false,
			primary: false,
		});

		expect(MailService.prototype.send).not.toHaveBeenCalled();
	});

	it('mails the token at the add when set to (point 29.1 A)', async () => {
		vi.mocked(useEnv)()['EMAIL_VERIFICATION_ON_IDENTITY_ADD'] = true;

		onTestFinished(() => {
			Reflect.deleteProperty(
				vi.mocked(useEnv)(),
				'EMAIL_VERIFICATION_ON_IDENTITY_ADD',
			);
		});

		tracker.on.select('directus_users').response({ password: 'hashed' });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValueOnce({ auth_login_attempts: null } as any);

		const signToken = vi.spyOn(jwt, 'sign')
			.mockReturnValueOnce('verify-token' as any);

		await service.addEmailIdentity(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c4',
			'ada@example.com',
		);

		expect(signToken).toHaveBeenCalledWith(
			{ identity: 'user-id-1', scope: 'identity-verification' },
			expect.any(String),
			{ expiresIn: '7d', issuer: 'directus' },
		);

		expect(MailService.prototype.send).toHaveBeenCalledWith({
			to: 'ada@example.com',
			subject: 'Verify your email address',
			text: oneLine`
				Verify this address:
				http://localhost:8055/users/identities/verify-email?token=verify-token
			`,
		});
	});

	it('mails a link to the verification_url given (point 132 A)', async () => {
		vi.mocked(useEnv)()['EMAIL_VERIFICATION_ON_IDENTITY_ADD'] = true;

		onTestFinished(() => {
			Reflect.deleteProperty(
				vi.mocked(useEnv)(),
				'EMAIL_VERIFICATION_ON_IDENTITY_ADD',
			);
		});

		tracker.on.select('directus_users').response({ password: 'hashed' });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValueOnce({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValueOnce('verify-token' as any);

		await service.addEmailIdentity(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000d0',
			'ada@example.com',
			'https://app.example.com/verify-identity',
		);

		expect(MailService.prototype.send).toHaveBeenCalledWith({
			to: 'ada@example.com',
			subject: 'Verify your email address',
			text: oneLine`
				Verify this address:
				https://app.example.com/verify-identity?token=verify-token
			`,
		});
	});

	it('refuses a verification_url the allow list lacks (point 132 A)', async () => {
		await expect(service.addEmailIdentity(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000d1',
			'ada@example.com',
			'https://evil.example.com/verify-identity',
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: oneLine`
				URL "https://evil.example.com/verify-identity" can't be used to
				verify identities
			`,
		}));

		expect(superCreateOneSpy).not.toHaveBeenCalled();
		expect(MailService.prototype.send).not.toHaveBeenCalled();
	});

	it('logs a verification mail that fails', async () => {
		vi.mocked(useEnv)()['EMAIL_VERIFICATION_ON_IDENTITY_ADD'] = true;

		onTestFinished(() => {
			Reflect.deleteProperty(
				vi.mocked(useEnv)(),
				'EMAIL_VERIFICATION_ON_IDENTITY_ADD',
			);
		});

		tracker.on.select('directus_users').response({ password: 'hashed' });

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValueOnce({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValueOnce('verify-token' as any);
		const mailError = new Error('SMTP down');

		vi.mocked(MailService.prototype.send)
			.mockRejectedValueOnce(mailError);

		const logError = vi.spyOn(useLogger(), 'error').mockReturnValue();
		onTestFinished(() => logError.mockRestore());

		await service.addEmailIdentity(
			'8e2b4c10-5d3a-4f6e-9a7b-000000000091',
			'ada@example.com',
		);

		await vi.waitFor(() => {
			expect(logError).toHaveBeenCalledWith(
				mailError,
				'Could not send address verification mail',
			);
		});
	});

	it('refuses an address that is no email', async () => {
		await expect(service.addEmailIdentity(
			'8e2b4c10-5d3a-4f6e-9a7b-000000000092',
			'not-an-email',
		)).rejects.toStrictEqual(new FailedValidationError({
			field: 'value',
			type: 'email',
			path: [],
		}));

		expect(superCreateOneSpy).not.toHaveBeenCalled();
		expect(MailService.prototype.send).not.toHaveBeenCalled();
	});
});

describe('requestIdentityVerification (point 20 A)', () => {
	it('mails the token of an own unverified identity', async () => {
		tracker.on.select('directus_user_identities').response([
			{
				id: 'identity-pw',
				kind: 'email',
				value: 'ada@x.test',
				verified: false,
			},
		]);

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValueOnce({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValueOnce('verify-token' as any);

		await service.requestIdentityVerification(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c5',
			'identity-pw',
		);

		expect(MailService.prototype.send).toHaveBeenCalledWith({
			to: 'ada@x.test',
			subject: 'Verify your email address',
			text: oneLine`
				Verify this address:
				http://localhost:8055/users/identities/verify-email?token=verify-token
			`,
		});
	});

	it('answers 503 on a mail that fails, logging it (point 151 A)', async () => {
		tracker.on.select('directus_user_identities').response([
			{
				id: 'identity-pw',
				kind: 'email',
				value: 'ada@x.test',
				verified: false,
			},
		]);

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValueOnce({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValueOnce('verify-token' as any);
		const mailError = new Error('SMTP down');

		vi.mocked(MailService.prototype.send)
			.mockRejectedValueOnce(mailError);

		const logError = vi.spyOn(useLogger(), 'error').mockReturnValue();
		onTestFinished(() => logError.mockRestore());

		await expect(service.requestIdentityVerification(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c5',
			'identity-pw',
		)).rejects.toStrictEqual(new ServiceUnavailableError({
			service: 'email',
			reason: 'Could not send the verification mail',
		}));

		expect(logError).toHaveBeenCalledWith(
			mailError,
			'Could not send address verification mail',
		);
	});

	it('mails a link to the verification_url given (point 132 A)', async () => {
		tracker.on.select('directus_user_identities').response([
			{
				id: 'identity-pw',
				kind: 'email',
				value: 'ada@x.test',
				verified: false,
			},
		]);

		vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValueOnce({ auth_login_attempts: null } as any);

		vi.spyOn(jwt, 'sign').mockReturnValueOnce('verify-token' as any);

		await service.requestIdentityVerification(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000d2',
			'identity-pw',
			'https://app.example.com/verify-identity',
		);

		expect(MailService.prototype.send).toHaveBeenCalledWith({
			to: 'ada@x.test',
			subject: 'Verify your email address',
			text: oneLine`
				Verify this address:
				https://app.example.com/verify-identity?token=verify-token
			`,
		});
	});

	it('refuses a verification_url the allow list lacks (point 132 A)', async () => {
		await expect(service.requestIdentityVerification(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000d3',
			'identity-pw',
			'https://evil.example.com/verify-identity',
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: oneLine`
				URL "https://evil.example.com/verify-identity" can't be used to
				verify identities
			`,
		}));

		expect(MailService.prototype.send).not.toHaveBeenCalled();
	});

	it('refuses an identity of another account', async () => {
		tracker.on.select('directus_user_identities').response([
			{
				id: 'identity-pw',
				kind: 'email',
				value: 'ada@x.test',
				verified: false,
			},
		]);

		await expect(service.requestIdentityVerification(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c6',
			'identity-other',
		)).rejects.toStrictEqual(new ForbiddenError({
			reason: `The identity "identity-other" isn't one of the account's`,
		}));

		expect(MailService.prototype.send).not.toHaveBeenCalled();
	});

	it('refuses an SSO identity', async () => {
		tracker.on.select('directus_user_identities').response([
			{
				id: 'identity-gh',
				kind: 'github',
				value: '1234',
				verified: false,
			},
		]);

		await expect(service.requestIdentityVerification(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c7',
			'identity-gh',
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The identity "identity-gh" has no address to verify',
		}));

		expect(MailService.prototype.send).not.toHaveBeenCalled();
	});

	it('refuses a verified identity', async () => {
		tracker.on.select('directus_user_identities').response([
			{
				id: 'identity-pw',
				kind: 'email',
				value: 'ada@x.test',
				verified: true,
			},
		]);

		await expect(service.requestIdentityVerification(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c8',
			'identity-pw',
		)).rejects.toStrictEqual(new InvalidPayloadError({
			reason: 'The identity "identity-pw" is verified already',
		}));

		expect(MailService.prototype.send).not.toHaveBeenCalled();
	});

	it('refuses a mail past the login attempts', async () => {
		// The limiter reads `new Date()` as well as `Date.now()`
		vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

		onTestFinished(() => {
			vi.useRealTimers();
		});

		tracker.on.select('directus_user_identities').response([
			{
				id: 'identity-pw',
				kind: 'email',
				value: 'ada@x.test',
				verified: false,
			},
		]);

		const readSettings = vi.spyOn(SettingsService.prototype, 'readSingleton')
			.mockResolvedValue({ auth_login_attempts: 1 } as any);

		onTestFinished(() => readSettings.mockRestore());

		await service.requestIdentityVerification(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c9',
			'identity-pw',
		);

		await expect(service.requestIdentityVerification(
			'8e2b4c10-5d3a-4f6e-9a7b-0000000000c9',
			'identity-pw',
		)).rejects.toStrictEqual(new HitRateLimitError({
			limit: 1,
			reset: new Date(1_764_460_801_000),
		}));

		expect(vi.mocked(MailService.prototype.send).mock.calls.length)
			.toBe(1);
	});
});

describe('verifyEmailIdentity (point 20 A)', () => {
	it('verifies the identity the token names', async () => {
		vi.useFakeTimers({ now: 1_764_460_800_000, toFake: ['Date'] });

		onTestFinished(() => {
			vi.useRealTimers();
		});

		vi.mocked(verifyJWT).mockReturnValueOnce({
			identity: '8e2b4c10-5d3a-4f6e-9a7b-0000000000d1',
			scope: 'identity-verification',
		} as any);

		tracker.on.select('directus_user_identities')
			.response({ id: '8e2b4c10-5d3a-4f6e-9a7b-0000000000d1' });

		await service.verifyEmailIdentity('verify-token');

		expect(superUpdateGroupsSpy).toHaveBeenCalledWith(
			[{
				// 91 A': the system verifies it, no user
				data: {
					verified: true,
					date_verified: new Date(1_764_460_800_000),
					user_verified: null,
				},
				keys: ['8e2b4c10-5d3a-4f6e-9a7b-0000000000d1'],
			}],
			expect.anything(),
		);
	});

	it('refuses a token of another scope', async () => {
		vi.mocked(verifyJWT).mockReturnValueOnce({
			email: 'ada@x.test',
			scope: 'password-reset',
		} as any);

		await expect(service.verifyEmailIdentity('reset-token'))
			.rejects.toStrictEqual(new ForbiddenError({
				reason: 'Not an identity verification token',
			}));

		expect(superUpdateGroupsSpy).not.toHaveBeenCalled();
	});

	it('refuses the token of a removed identity', async () => {
		vi.mocked(verifyJWT).mockReturnValueOnce({
			identity: '8e2b4c10-5d3a-4f6e-9a7b-0000000000d2',
			scope: 'identity-verification',
		} as any);

		tracker.on.select('directus_user_identities').response(undefined);

		await expect(service.verifyEmailIdentity('verify-token'))
			.rejects.toStrictEqual(new InvalidPayloadError({
				reason: 'Invalid verification code',
			}));

		expect(superUpdateGroupsSpy).not.toHaveBeenCalled();
	});
});
