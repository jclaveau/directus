import { SchemaBuilder } from '@directus/schema-builder';
import type { Accountability } from '@directus/types';
import { getSimpleHash } from '@directus/utils';
import jwt from 'jsonwebtoken';
import knex, { type Knex } from 'knex';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
	signAddressProof,
	signAddressVerification,
} from '../auth/utils/address-tokens.js';
import { resolveSsoIdentity } from '../auth/utils/sso-identity.js';
import emitter from '../emitter.js';
import { AddressProofsService } from './address-proofs.js';
import { MailService } from './mail/index.js';
import { SettingsService } from './settings.js';
import { UserEmailsService } from './user-emails.js';
import { UserIdentitiesService } from './user-identities.js';
import { UsersService } from './users.js';

const commitSwitch = vi.hoisted(() => ({ isRefused: false }));

// The last statement of an outermost transaction fails when the switch is on
vi.mock('../utils/transaction.js', async (importOriginal) => {
	const original = await importOriginal<
		typeof import('../utils/transaction.js')
	>();

	return {
		...original,
		transaction: (database: Knex, handler: any, ...others: any[]) => {
			return (original.transaction as any)(
				database,
				async (trx: Knex) => {
					const handled = await handler(trx);

					if (commitSwitch.isRefused && !database.isTransaction) {
						throw new Error('Commit refused');
					}

					return handled;
				},
				...others,
			);
		},
	};
});

vi.mock('../../src/database/index', () => {
	return {
		default: vi.fn(),
		getDatabaseForAccountability: vi.fn(),
		getDatabaseClient: vi.fn().mockReturnValue('sqlite'),
	};
});

vi.mock('../cache.js', () => {
	return {
		getCache: vi.fn().mockReturnValue({
			cache: null,
			systemCache: null,
			localSchemaCache: null,
			lockCache: null,
		}),
		getCacheValue: vi.fn(),
		setCacheValue: vi.fn(),
		clearSystemCache: vi.fn(),
	};
});

// The real one loads the app
vi.mock('../auth.js', () => {
	return { findAuthProvider: vi.fn(), getAuthProvider: vi.fn() };
});

vi.mock('../auth/auth-providers.js', () => {
	return { findProviderNameByKind: vi.fn((identityKind) => identityKind) };
});

vi.mock('./mail', () => {
	const MailService = vi.fn();
	MailService.prototype.send = vi.fn().mockResolvedValue(undefined);

	return { MailService };
});

vi.mock('@directus/env', () => {
	return {
		useEnv: vi.fn().mockReturnValue({
			AUTH_PROVIDERS: ['google', 'email'],
			AUTH_EMAIL_PROTOCOL: 'password',
			AUTH_EMAIL_REFUSE_UNMAILABLE_DOMAIN: false,
			EMAIL_TEMPLATES_PATH: './templates',
			EMAIL_VERIFICATION_TOKEN_TTL: '7d',
			PUBLIC_URL: 'http://localhost:8055',
			REAUTHENTICATION_TTL: '5m',
			REGISTER_STALL_TIME: 0,
			SECRET: 'test-secret-of-32-characters-long',
			USER_ACCOUNT_URL: 'https://front.example.com/account',
			USER_VERIFY_EMAIL_URL: 'https://front.example.com/verify-email',
		}),
	};
});

vi.mock('../utils/validate-user-count-integrity.js');

const schema = new SchemaBuilder()
	.collection('directus_users', (c) => {
		c.field('id').string()
			.primary()
			.options({ special: ['uuid'] });

		c.field('first_name').string();
		c.field('last_name').string();
		c.field('language').string();
		c.field('password').string();
		c.field('role').uuid();
		c.field('status').string();
		c.field('emails').o2m('directus_user_emails', 'user');
		c.field('identities').o2m('directus_user_identities', 'user');
	})
	.collection('directus_user_emails', (c) => {
		c.field('id').string()
			.primary()
			.options({ special: ['uuid'] });

		c.field('user').uuid();
		c.field('address').string();
		c.field('contact').boolean();
		c.field('date_created').timestamp();
		c.field('identities').o2m('directus_user_identities', 'email');
	})
	.collection('directus_user_identities', (c) => {
		c.field('id').string()
			.primary()
			.options({ special: ['uuid'] });

		c.field('user').uuid();
		c.field('kind').string();
		c.field('value').string();
		c.field('email').uuid();
		c.field('user_verified').uuid();
		c.field('date_created').timestamp();
		c.field('auth_data').json();
		c.field('user_info').json();
		c.field('scope').text();
	})
	.collection('directus_auth_events', (c) => {
		c.field('id').id();
		c.field('event').string();
		c.field('address').string();
		c.field('from_user').uuid();
		c.field('to_user').uuid();
		c.field('user_created').uuid();
		c.field('ip').string();
		c.field('date_created').timestamp();
	})
	.collection('directus_notifications', (c) => {
		c.field('id').id();
		c.field('recipient').uuid();
		c.field('subject').string();
		c.field('message').text();
	})
	.build();

for (const collection of Object.values(schema.collections)) {
	collection.accountability = null;
}

const accountEvents = [
	'users.create',
	'users.update',
	'user_emails.create',
	'user_emails.update',
	'user_emails.delete',
	'user_identities.create',
	'user_identities.update',
	'user_identities.delete',
	'auth_events.create',
	'notifications.create',
];

const ada = { user: 'ada', session: 'ada-session' } as Accountability;
const bob = { user: 'bob', session: 'bob-session' } as Accountability;

const googleProfile = {
	logPrefix: '[OpenID]',
	provider: 'google',
	requireVerifiedEmail: true,
	emailVerifiedClaim: true,
	userInfo: null,
	scope: 'openid',
	updatePayload: {},
	createPayload: { first_name: 'Eve' },
	hookMeta: {},
	allowPublicRegistration: true,
};

const signMailToken = (tokenClaims: Record<string, unknown>) => {
	return jwt.sign(
		tokenClaims,
		'test-secret-of-32-characters-long',
		{ expiresIn: '1d', issuer: 'directus' },
	);
};

/** One flow opening its own transaction, and each hook its commit fires */
const accountFlows: [string, (database: Knex) => Promise<unknown>, string[]][] = [
	[
		'UserEmailsService.updateAccountEmail',
		(database) => {
			return new UserEmailsService({ knex: database, schema })
				.updateAccountEmail('ada', 'email-ada-home', { contact: true });
		},
		['user_emails.update', 'user_emails.update'],
	],
	[
		'UserEmailsService.removeAccountEmail',
		(database) => {
			return new UserEmailsService({ knex: database, schema })
				.removeAccountEmail('ada', 'email-ada-home');
		},
		['user_emails.delete', 'user_identities.delete', 'auth_events.create'],
	],
	[
		'UserIdentitiesService.removeAccountIdentity',
		(database) => {
			return new UserIdentitiesService({ knex: database, schema })
				.removeAccountIdentity(
					'ada',
					'3b5f8a21-7d4c-4e96-a0b2-6c1d9f8e2a73',
				);
		},
		[
			'user_identities.delete',
			'user_emails.update',
			'user_emails.update',
			'notifications.create',
		],
	],
	[
		'AddressProofsService.verifyAddress, a new address',
		(database) => {
			return new AddressProofsService({
				knex: database,
				schema,
				accountability: ada,
			}).verifyAddress(signAddressVerification({
				user: 'ada',
				address: 'new@example.com',
				flow: 'add',
			}), null);
		},
		['user_emails.create', 'auth_events.create', 'user_identities.create'],
	],
	[
		'AddressProofsService.verifyAddress, a sign-up',
		(database) => {
			return new AddressProofsService({
				knex: database,
				schema,
				accountability: { user: 'dan' } as Accountability,
			}).verifyAddress(signAddressVerification({
				user: 'dan',
				address: 'dan@example.com',
				flow: 'sign-up',
			}), null);
		},
		['user_identities.create', 'users.update'],
	],
	[
		'AddressProofsService.verifyProvenAddress',
		(database) => {
			return new AddressProofsService({
				knex: database,
				schema,
				accountability: bob,
			}).verifyProvenAddress(signAddressProof({
				address: 'bob@example.com',
				providers: ['email'],
				canRegister: false,
				identity: { kind: 'google', value: 'bob-google' },
			}, '5m'), null);
		},
		['user_identities.create', 'auth_events.create'],
	],
	[
		'AddressProofsService.registerProvenAddress',
		(database) => {
			return new AddressProofsService({ knex: database, schema })
				.registerProvenAddress(signAddressProof({
					address: 'bob@example.com',
					providers: ['email'],
					canRegister: true,
					identity: { kind: 'google', value: 'eve-google' },
				}, '5m'), null);
		},
		[
			'user_emails.delete',
			'notifications.create',
			'user_emails.create',
			'users.create',
			'user_identities.create',
			'auth_events.create',
		],
	],
	[
		'AddressProofsService.takeBackUnverifiedAddress',
		(database) => {
			return new AddressProofsService({
				knex: database,
				schema,
				accountability: ada,
			}).takeBackUnverifiedAddress(signAddressProof({
				address: 'bob@example.com',
				providers: ['email'],
				canRegister: false,
				takeBackTo: 'ada',
				identity: { kind: 'github', value: 'ada-github' },
			}, '5m'));
		},
		[
			'user_emails.delete',
			'notifications.create',
			'auth_events.create',
			'user_emails.create',
			'auth_events.create',
			'user_identities.update',
			'user_emails.update',
			'user_emails.update',
		],
	],
	[
		'resolveSsoIdentity, a link',
		(database) => {
			return resolveSsoIdentity(
				{ knex: database, schema },
				{
					...googleProfile,
					identifier: 'ada-google',
					email: 'new@example.com',
					updatePayload: { first_name: 'Ada' },
				},
				{ purpose: 'link', accountUserId: 'ada' },
			);
		},
		[
			'user_emails.create',
			'auth_events.create',
			'user_identities.create',
			'users.update',
			'auth_events.create',
		],
	],
	[
		'resolveSsoIdentity, a login joining the account of its address',
		(database) => {
			return resolveSsoIdentity(
				{ knex: database, schema },
				{
					...googleProfile,
					identifier: 'ada-google',
					email: 'ada@example.com',
				},
				{ purpose: 'login', accountUserId: null },
			);
		},
		['user_identities.create', 'auth_events.create'],
	],
	[
		'resolveSsoIdentity, a register',
		(database) => {
			return resolveSsoIdentity(
				{ knex: database, schema },
				{
					...googleProfile,
					identifier: 'eve-google',
					email: 'eve@example.com',
				},
				{ purpose: 'register', accountUserId: null },
			);
		},
		[
			'user_emails.create',
			'user_identities.create',
			'users.create',
			'user_identities.update',
			'auth_events.create',
		],
	],
	[
		'UsersService.acceptInvite',
		(database) => {
			return new UsersService({ knex: database, schema }).acceptInvite(
				signMailToken({ email: 'carl@example.com', scope: 'invite' }),
				'new-password',
			);
		},
		['users.update', 'user_identities.create'],
	],
	[
		'UsersService.registerUser',
		(database) => {
			return new UsersService({ knex: database, schema })
				.registerUser({ email: 'eve@example.com', password: 'new-password' });
		},
		['user_emails.create', 'users.create', 'auth_events.create'],
	],
	[
		'UsersService.resetPassword',
		(database) => {
			return new UsersService({ knex: database, schema }).resetPassword(
				signMailToken({
					email: 'bob@example.com',
					scope: 'password-reset',
					hash: getSimpleHash('bob-password'),
				}),
				'new-password',
			);
		},
		['users.update', 'users.update', 'user_identities.create'],
	],
];

describe('the action hooks of the account writes (305 A)', () => {
	let database: Knex;
	let writeLog: string[];

	const recordHook = ({ event }: Record<string, any>) => {
		writeLog.push(event);
	};

	beforeEach(async () => {
		commitSwitch.isRefused = false;

		database = knex.default({
			client: 'sqlite3',
			connection: { filename: ':memory:' },
			useNullAsDefault: true,
			pool: { min: 1, max: 1 },
		});

		await database.schema.createTable('directus_users', (table) => {
			table.string('id').primary();
			table.string('first_name');
			table.string('last_name');
			table.string('language');
			table.string('password');
			table.string('role');
			table.string('status');
		});

		await database.schema.createTable('directus_user_emails', (table) => {
			table.string('id').primary();
			table.string('user');
			table.string('address');
			table.boolean('contact').defaultTo(false);
			table.timestamp('date_created').defaultTo('2026-12-01T00:00:00.000Z');
		});

		await database.schema.createTable('directus_user_identities', (table) => {
			table.string('id').primary();
			table.string('user');
			table.string('kind');
			table.string('value');
			table.string('email');
			table.string('user_verified');
			table.timestamp('date_created').defaultTo('2026-12-01T00:00:00.000Z');
			table.json('auth_data');
			table.json('user_info');
			table.text('scope');
		});

		await database.schema.createTable('directus_auth_events', (table) => {
			table.increments('id');
			table.string('event');
			table.string('address');
			table.string('from_user');
			table.string('to_user');
			table.string('user_created');
			table.string('ip');
			table.timestamp('date_created');
		});

		await database.schema.createTable('directus_notifications', (table) => {
			table.increments('id');
			table.string('recipient');
			table.string('subject');
			table.text('message');
		});

		await database.schema.createTable('directus_sessions', (table) => {
			table.string('token').primary();
			table.string('user');
			table.string('login_id');
			table.timestamp('expires');
			table.timestamp('last_reauthentication');
		});

		await database('directus_users').insert([
			{ id: 'ada', status: 'active', password: 'ada-password' },
			{ id: 'bob', status: 'active', password: 'bob-password' },
			{ id: 'carl', status: 'invited' },
			{ id: 'dan', status: 'unverified', password: 'dan-password' },
		]);

		await database('directus_user_emails').insert([
			{
				id: 'email-ada',
				user: 'ada',
				address: 'ada@example.com',
				contact: true,
			},
			{ id: 'email-ada-home', user: 'ada', address: 'home@example.com' },
			{
				id: 'email-bob',
				user: 'bob',
				address: 'bob@example.com',
				contact: true,
			},
			{
				id: 'email-carl',
				user: 'carl',
				address: 'carl@example.com',
				contact: true,
			},
			{
				id: 'email-dan',
				user: 'dan',
				address: 'dan@example.com',
				contact: true,
			},
		]);

		await database('directus_user_identities').insert([
			{
				id: '3b5f8a21-7d4c-4e96-a0b2-6c1d9f8e2a73',
				user: 'ada',
				kind: 'github',
				value: 'ada-github',
				email: 'email-ada',
			},
			{
				id: 'identity-ada-home',
				user: 'ada',
				kind: 'mail-link',
				value: 'email-ada-home',
				email: 'email-ada-home',
			},
		]);

		await database('directus_sessions').insert([
			{
				token: 'ada-session',
				user: 'ada',
				login_id: 'ada-login',
				expires: new Date(Date.now() + 60_000),
				last_reauthentication: new Date(),
			},
			{
				token: 'bob-session',
				user: 'bob',
				login_id: 'bob-login',
				expires: new Date(Date.now() + 60_000),
				last_reauthentication: new Date(),
			},
		]);

		vi.spyOn(SettingsService.prototype, 'readSingleton').mockResolvedValue({
			public_registration: true,
			public_registration_verify_email: false,
			public_registration_role: null,
			public_registration_email_filter: null,
			auth_password_policy: null,
		} as any);

		writeLog = [];

		database.on('query', ({ sql }: { sql: string }) => {
			if (['COMMIT;', 'ROLLBACK', 'ROLLBACK;'].includes(sql)) {
				writeLog.push(sql);
			}
		});

		for (const accountEvent of accountEvents) {
			emitter.onAction(accountEvent, recordHook);
		}
	});

	afterEach(async () => {
		for (const accountEvent of accountEvents) {
			emitter.offAction(accountEvent, recordHook);
		}

		vi.restoreAllMocks();
		await database.destroy();
	});

	test.each(accountFlows)(
		'%s fires each once, after its commit',
		async (_flowName, runFlow, firedEvents) => {
			await runFlow(database);

			expect(writeLog).toStrictEqual(['COMMIT;', ...firedEvents]);
		},
	);

	test.each(accountFlows)(
		'%s fires none when it rolls back',
		async (_flowName, runFlow) => {
			commitSwitch.isRefused = true;

			await expect(runFlow(database)).rejects.toThrow('Commit refused');

			expect(writeLog).toStrictEqual(['ROLLBACK']);
		},
	);

	test('a registration is mailed when a hook throws at once (306 A)', async () => {
		vi.mocked(SettingsService.prototype.readSingleton).mockResolvedValue({
			public_registration: true,
			public_registration_verify_email: true,
			public_registration_role: null,
			public_registration_email_filter: null,
			auth_password_policy: null,
		} as any);

		const sendMail = vi.mocked(MailService.prototype.send);
		sendMail.mockClear();

		const throwingHook = () => {
			throw new Error('Hook failed');
		};

		emitter.onAction('users.create', throwingHook);

		try {
			await new UsersService({ knex: database, schema })
				.registerUser({ email: 'eve@example.com', password: 'new-password' });
		}
		finally {
			emitter.offAction('users.create', throwingHook);
		}

		expect(
			await database('directus_user_emails')
				.where({ address: 'eve@example.com' })
				.count({ stored: '*' }),
		).toStrictEqual([{ stored: 1 }]);

		expect(sendMail.mock.calls).toStrictEqual([
			[
				expect.objectContaining({
					to: 'eve@example.com',
					template: expect.objectContaining({
						codedSubject: 'Verify your email address',
					}),
				}),
			],
		]);
	});
});
