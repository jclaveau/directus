import { InvalidPayloadError } from '@directus/errors';
import { oneLine } from '@directus/utils';
import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { recordAuthEvents } from './auth-events.js';
import { ItemsService } from './items.js';
import { MailService } from './mail/index.js';
import { NotificationsService } from './notifications.js';
import { requestStore } from '../utils/request-store.js';
import { listAccountProviders } from '../auth/utils/account-logins.js';
import { signAddressProof } from '../auth/utils/address-tokens.js';
import {
	recordClaimAndCreateHeldAddressError,
	createHeldAddressError,
	flagProvedAddressContact,
	joinProofIdentity,
	mailLinkedIdentity,
	releaseAddress,
	writeProvenAddress,
} from './proven-addresses.js';
import { fetchEmailByAddress } from '../auth/utils/stored-user-emails.js';
import { fetchIdentityByKindValue } from '../auth/utils/stored-user-identities.js';

const mockedDeps = vi.hoisted(() => {
	return {
		env: {
			PUBLIC_URL: 'https://cms.example.com',
			USER_ACCOUNT_URL: 'https://front.example.com/account',
			AUTH_PROVIDERS: ['github', 'google', 'email'],
			AUTH_EMAIL_PROTOCOL: 'password',
			EMAIL_TEMPLATES_PATH: './templates',
		} as Record<string, unknown>,
		logger: { error: vi.fn() },
		createEmail: vi.fn(),
		updateEmail: vi.fn(),
		createIdentity: vi.fn(),
		updateIdentity: vi.fn(),
		deleteIdentities: vi.fn(),
		deleteItem: vi.fn(),
		updateItem: vi.fn(),
		sendMail: vi.fn(),
		createNotification: vi.fn(),
	};
});

vi.mock('@directus/env', () => {
	return {
		useEnv: () => mockedDeps.env,
	};
});

vi.mock('../logger/index.js', () => {
	return {
		useLogger: () => mockedDeps.logger,
	};
});

vi.mock('./auth-events.js', () => ({ recordAuthEvents: vi.fn() }));

vi.mock('./items.js', () => {
	return {
		ItemsService: vi.fn(function () {
			return {
				deleteOne: mockedDeps.deleteItem,
				updateOne: mockedDeps.updateItem,
			};
		}),
	};
});

vi.mock('./mail/index.js', () => {
	return {
		MailService: vi.fn(function () {
			return { send: mockedDeps.sendMail };
		}),
	};
});

vi.mock('./notifications.js', () => {
	return {
		NotificationsService: vi.fn(function () {
			return { createOne: mockedDeps.createNotification };
		}),
	};
});

vi.mock('./user-emails.js', () => {
	return {
		systemEmailsService: () => {
			return {
				createOne: mockedDeps.createEmail,
				updateOne: mockedDeps.updateEmail,
			};
		},
	};
});

vi.mock('./user-identities.js', () => {
	return {
		systemIdentitiesService: () => {
			return {
				createOne: mockedDeps.createIdentity,
				updateOne: mockedDeps.updateIdentity,
				deleteByQuery: mockedDeps.deleteIdentities,
			};
		},
	};
});

vi.mock('../auth/utils/account-logins.js', () => {
	return { listAccountProviders: vi.fn() };
});

vi.mock('../auth/utils/address-tokens.js', () => ({ signAddressProof: vi.fn() }));

vi.mock('../auth/utils/stored-user-emails.js', async (importOriginal) => {
	return {
		...await importOriginal<object>(),
		fetchEmailByAddress: vi.fn(),
	};
});

vi.mock('../auth/utils/stored-user-identities.js', async (importOriginal) => {
	return {
		...await importOriginal<object>(),
		fetchIdentityByKindValue: vi.fn(),
	};
});

const mockedKnex = knex.default({ client: MockClient, dialect: 'pg' });
const knexTracker = createTracker(mockedKnex);

afterEach(() => {
	knexTracker.reset();
	vi.resetAllMocks();
});

test('writeProvenAddress keeps an address of the account', async () => {
	vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
		id: 'email-1',
		user: 'ann',
		address: 'ann@example.com',
	} as any);

	expect(await writeProvenAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		'ann@example.com',
		'google',
	)).toBe('email-1');

	expect(mockedDeps.createEmail).not.toHaveBeenCalled();
	expect(mockedDeps.updateEmail).not.toHaveBeenCalled();
});

test('writeProvenAddress writes the mail-link identity of a link', async () => {
	vi.mocked(fetchEmailByAddress).mockResolvedValueOnce(undefined);
	vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce(undefined);
	mockedDeps.createEmail.mockResolvedValueOnce('email-1');

	expect(await writeProvenAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		'Ann@Example.com',
		'mail-link',
	)).toBe('email-1');

	expect(mockedDeps.createEmail.mock.calls).toStrictEqual([
		[
			{ user: 'ann', address: 'Ann@Example.com' },
			{ bypassEmitAction: undefined },
		],
	]);

	expect(mockedDeps.createIdentity.mock.calls).toStrictEqual([[{
		user: 'ann',
		kind: 'mail-link',
		value: 'email-1',
		email: 'email-1',
	}, { bypassEmitAction: undefined }]]);
});

test('writeProvenAddress writes nothing on a second link (180.1 A)', async () => {
	vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
		id: 'email-1',
		user: 'ann',
		address: 'ann@example.com',
	} as any);

	vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
		id: 'identity-1',
		user: 'ann',
		kind: 'mail-link',
		value: 'email-1',
		email: 'email-1',
	} as any);

	knexTracker.on.select('directus_user_emails').response([{ id: 'email-1' }]);

	expect(await writeProvenAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		'ann@example.com',
		'mail-link',
	)).toBe('email-1');

	// Two clicks at once: the second reads the identity once the first wrote it
	expect(knexTracker.history.select[0]?.sql).toBe(
		'select "id" from "directus_user_emails" where "id" = $1 for update',
	);

	expect(vi.mocked(fetchIdentityByKindValue).mock.calls).toStrictEqual([
		[mockedKnex, 'mail-link', 'email-1'],
	]);

	expect(mockedDeps.createEmail).not.toHaveBeenCalled();
	expect(mockedDeps.updateEmail).not.toHaveBeenCalled();
	expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
});

test('writeProvenAddress leaves an SSO proof to its identity', async () => {
	vi.mocked(fetchEmailByAddress).mockResolvedValueOnce(undefined);
	mockedDeps.createEmail.mockResolvedValueOnce('email-1');

	expect(await writeProvenAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		'ann@example.com',
		'google',
	)).toBe('email-1');

	expect(mockedDeps.createEmail.mock.calls).toStrictEqual([
		[
			{ user: 'ann', address: 'ann@example.com' },
			{ bypassEmitAction: undefined },
		],
	]);

	expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
});

test('writeProvenAddress refuses an address of another account', async () => {
	vi.mocked(fetchEmailByAddress).mockResolvedValueOnce({
		id: 'email-1',
		user: 'bob',
		address: 'ann@example.com',
	} as any);

	vi.mocked(listAccountProviders).mockResolvedValueOnce(['google']);

	await expect(writeProvenAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		'ann@example.com',
		'google',
	)).rejects.toMatchObject({
		code: 'ADDRESS_ON_OTHER_ACCOUNT',
		status: 409,
		message: 'Another account uses "ann@example.com". Log in to it with Google.',
		extensions: { address: 'ann@example.com', providers: ['google'] },
	});

	expect(vi.mocked(listAccountProviders).mock.calls).toStrictEqual([
		[mockedKnex, 'bob'],
	]);

	expect(mockedDeps.updateEmail).not.toHaveBeenCalled();
});

test('createHeldAddressError offers nothing to pend (180.1 A)', async () => {
	vi.mocked(listAccountProviders).mockResolvedValueOnce([]);

	expect(await createHeldAddressError(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{ id: 'email-1', user: 'bob', address: 'ann@example.com' } as any,
	)).toMatchObject({
		code: 'ADDRESS_ON_OTHER_ACCOUNT',
		status: 409,
		message: 'Another account uses "ann@example.com".',
		extensions: { address: 'ann@example.com', providers: [] },
	});

	expect(recordAuthEvents).not.toHaveBeenCalled();
});

test(oneLine`
	recordClaimAndCreateHeldAddressError logs the claim and pends the SSO proof
`, async () => {
	vi.mocked(listAccountProviders).mockResolvedValueOnce(['email']);
	vi.mocked(signAddressProof).mockReturnValueOnce('proof-token');

	const claimError: any = await recordClaimAndCreateHeldAddressError(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{ id: 'email-1', user: 'bob', address: 'ann@example.com' } as any,
		{ canRegister: true, identity: { kind: 'github', value: 'ann-sub' } },
	);

	expect(claimError.message).toBe(
		'"ann@example.com" is on another account. Log in to it to add GitHub there, or'
		+ ' open a new account.',
	);

	expect(claimError.extensions).toStrictEqual({
		address: 'ann@example.com',
		providers: ['email'],
		canRegister: true,
		proof: 'proof-token',
		provider: 'github',
	});

	expect(vi.mocked(signAddressProof).mock.calls).toStrictEqual([[
		{
			address: 'ann@example.com',
			providers: ['email'],
			canRegister: true,
			identity: { kind: 'github', value: 'ann-sub' },
		},
		'5m',
	]]);

	expect(vi.mocked(recordAuthEvents).mock.calls).toStrictEqual([[
		{ knex: mockedKnex, schema: 'schema' },
		[{
			event: 'address_claim',
			address: 'ann@example.com',
			from_user: 'bob',
		}],
	]]);
});

test(oneLine`
	recordClaimAndCreateHeldAddressError names no provider for a mailbox proof
`, async () => {
	vi.mocked(listAccountProviders).mockResolvedValueOnce(['email']);
	vi.mocked(signAddressProof).mockReturnValueOnce('proof-token');

	const claimError: any = await recordClaimAndCreateHeldAddressError(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{ id: 'email-1', user: 'bob', address: 'ann@example.com' } as any,
		{ canRegister: false, takeBackTo: 'ann' },
	);

	expect(claimError.message).toBe(
		'"ann@example.com" is on another account. Log in to it.',
	);

	expect(claimError.extensions).toStrictEqual({
		address: 'ann@example.com',
		providers: ['email'],
		canRegister: false,
		proof: 'proof-token',
	});
});

test('releaseAddress hands the contact to the next address', async () => {
	knexTracker.on.select('directus_user_emails').response({ id: 'email-2' });
	knexTracker.on.select('directus_users').response({ language: null });

	await releaseAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			id: 'email-1',
			user: 'bob',
			address: 'ann@example.com',
			contact: true,
		} as any,
	);

	expect(vi.mocked(ItemsService).mock.calls).toStrictEqual([[
		'directus_user_emails',
		{ knex: mockedKnex, schema: 'schema', accountability: null },
	]]);

	expect(mockedDeps.deleteItem.mock.calls).toStrictEqual([[
		'email-1',
		{ bypassEmitAction: undefined },
	]]);

	expect(knexTracker.history.select[0]!.sql).toBe(
		'select "id" from "directus_user_emails" where "user" = $1'
		+ ' order by EXISTS (select 1 from "directus_user_identities"'
		+ ' where "directus_user_identities"."email"'
		+ ' = "directus_user_emails"."id") desc,'
		+ ' "date_created" asc, "id" asc limit $2',
	);

	expect(knexTracker.history.select[0]!.bindings).toStrictEqual(['bob', 1]);

	expect(mockedDeps.updateItem.mock.calls).toStrictEqual([
		['email-2', { contact: true }, { bypassEmitAction: undefined }],
	]);

	expect(vi.mocked(NotificationsService).mock.calls).toStrictEqual([
		[{ knex: mockedKnex, schema: 'schema', accountability: null }],
	]);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'bob',
		subject: 'ann@example.com left your account',
		message: 'The owner of ann@example.com proved it is theirs: it moved to'
			+ ' their account. Yours keeps everything else.',
	}, { bypassEmitAction: undefined }]]);
});

test('releaseAddress tells the account in its own language (238.1 A)', async () => {
	knexTracker.on.select('directus_user_emails').response(undefined);
	knexTracker.on.select('directus_users').response({ language: 'fr-FR' });

	await releaseAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			id: 'email-1',
			user: 'bob',
			address: 'ann@example.com',
			contact: true,
		} as any,
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'bob',
		subject: 'ann@example.com a quitté votre compte',
		message: 'Le propriétaire de ann@example.com a prouvé que cette adresse est'
			+ ' la sienne : elle est passée sur son compte. Le vôtre garde tout le'
			+ ' reste.',
	}, { bypassEmitAction: undefined }]]);
});

test('releaseAddress tells the account in a custom template (89 A)', async () => {
	const customTemplatesPath = mkdtempSync(
		path.join(tmpdir(), 'mail-templates-'),
	);

	mkdirSync(path.join(customTemplatesPath, 'fr'));

	writeFileSync(
		path.join(customTemplatesPath, 'fr', 'notification-address-released.liquid'),
		'{% capture subject %}{{ address }} a quitté ton compte{% endcapture %}\n'
		+ 'Le propriétaire de {{ address }} a prouvé que cette adresse est la'
		+ ' sienne : elle est passée sur son compte. Le tien garde tout le reste.\n',
	);

	mockedDeps.env['EMAIL_TEMPLATES_PATH'] = customTemplatesPath;

	onTestFinished(() => {
		mockedDeps.env['EMAIL_TEMPLATES_PATH'] = './templates';
		rmSync(customTemplatesPath, { recursive: true });
	});

	knexTracker.on.select('directus_user_emails').response(undefined);
	knexTracker.on.select('directus_users').response({ language: 'fr-FR' });

	await releaseAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			id: 'email-1',
			user: 'bob',
			address: 'ann@example.com',
			contact: true,
		} as any,
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'bob',
		subject: 'ann@example.com a quitté ton compte',
		message: 'Le propriétaire de ann@example.com a prouvé que cette adresse est'
			+ ' la sienne : elle est passée sur son compte. Le tien garde tout le'
			+ ' reste.',
	}, { bypassEmitAction: undefined }]]);
});

test('releaseAddress deletes the identities of the address (301 A)', async () => {
	knexTracker.on.select('directus_user_emails').response(undefined);
	knexTracker.on.select('directus_users').response({ language: null });

	await releaseAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			id: 'email-1',
			user: 'bob',
			address: 'ann@example.com',
			contact: false,
		} as any,
	);

	expect(mockedDeps.deleteIdentities.mock.calls).toStrictEqual([[
		{ filter: { email: { _eq: 'email-1' } }, limit: -1 },
		{ bypassLimits: true, bypassEmitAction: undefined },
	]]);

	expect(mockedDeps.deleteItem.mock.calls).toStrictEqual([[
		'email-1',
		{ bypassEmitAction: undefined },
	]]);
});

test('releaseAddress leaves an account without address (175 A)', async () => {
	knexTracker.on.select('directus_user_emails').response(undefined);
	knexTracker.on.select('directus_users').response({ language: null });

	await releaseAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			id: 'email-1',
			user: 'bob',
			address: 'ann@example.com',
			contact: true,
		} as any,
	);

	expect(mockedDeps.updateEmail).not.toHaveBeenCalled();
	expect(mockedDeps.createNotification).toHaveBeenCalledTimes(1);
});

test('releaseAddress keeps the contact of a secondary address', async () => {
	knexTracker.on.select('directus_users').response({ language: null });

	await releaseAddress(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			id: 'email-1',
			user: 'bob',
			address: 'ann@example.com',
			contact: false,
		} as any,
	);

	expect(mockedDeps.deleteItem.mock.calls).toStrictEqual([[
		'email-1',
		{ bypassEmitAction: undefined },
	]]);

	expect(knexTracker.history.select.map(({ sql }) => sql)).toStrictEqual([
		'select "language" from "directus_users" where "id" = $1 limit $2',
	]);

	expect(mockedDeps.updateItem).not.toHaveBeenCalled();
	expect(mockedDeps.createNotification).toHaveBeenCalledTimes(1);
});

test('joinProofIdentity points a known identity at its address', async () => {
	vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
		id: 'identity-1',
		user: 'ann',
	} as any);

	await expect(joinProofIdentity(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		{ kind: 'github', value: 'ann-sub' },
		'email-1',
	)).resolves.toBe(false);

	expect(vi.mocked(fetchIdentityByKindValue).mock.calls).toStrictEqual([
		[mockedKnex, 'github', 'ann-sub'],
	]);

	expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([
		['identity-1', { email: 'email-1' }, { bypassEmitAction: undefined }],
	]);

	expect(mockedDeps.createIdentity).not.toHaveBeenCalled();
});

test(oneLine`
	joinProofIdentity hands the contact of the address a known identity leaves
	to the one it proves (239.1 A)
`, async () => {
	vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
		id: 'identity-1',
		user: 'ann',
		email: 'email-left',
	} as any);

	knexTracker.on.select('directus_user_emails').response({ contact: true });

	await joinProofIdentity(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		{ kind: 'github', value: 'ann-sub' },
		'email-1',
	);

	expect(knexTracker.history.select).toMatchObject([{
		sql: 'select "contact" from "directus_user_emails" where "id" = $1 limit $2',
		bindings: ['email-left', 1],
	}]);

	expect(mockedDeps.updateIdentity.mock.calls).toStrictEqual([
		['identity-1', { email: 'email-1' }, { bypassEmitAction: undefined }],
	]);

	expect(mockedDeps.updateEmail.mock.calls).toStrictEqual([
		['email-1', { contact: true }, { bypassEmitAction: undefined }],
	]);
});

test(oneLine`
	joinProofIdentity keeps the contact off the address a known identity
	leaves (239.1 A)
`, async () => {
	vi.mocked(fetchIdentityByKindValue).mockResolvedValueOnce({
		id: 'identity-1',
		user: 'ann',
		email: 'email-left',
	} as any);

	knexTracker.on.select('directus_user_emails').response({ contact: false });

	await joinProofIdentity(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		{ kind: 'github', value: 'ann-sub' },
		'email-1',
	);

	expect(mockedDeps.updateEmail).not.toHaveBeenCalled();
});

test.each([undefined, { id: 'identity-1', user: 'bob' }])(
	'joinProofIdentity creates the identity over %j',
	async (knownIdentity) => {
		vi.mocked(fetchIdentityByKindValue)
			.mockResolvedValueOnce(knownIdentity as any);

		await expect(joinProofIdentity(
			{ knex: mockedKnex, schema: 'schema' } as any,
			'ann',
			{ kind: 'github', value: 'ann-sub', account: { first_name: 'Ann' } },
			'email-1',
		)).resolves.toBe(true);

		expect(mockedDeps.createIdentity.mock.calls).toStrictEqual([[{
			user: 'ann',
			kind: 'github',
			value: 'ann-sub',
			email: 'email-1',
		}, { bypassEmitAction: undefined }]]);

		expect(mockedDeps.updateIdentity).not.toHaveBeenCalled();
	},
);

test('mailLinkedIdentity tells the other verified addresses', async () => {
	knexTracker.on.select('directus_user_emails').response([
		{ address: 'ann@home.test' },
		{ address: 'ann@work.test' },
	]);

	knexTracker.on.select('directus_users').response({ language: null });
	mockedDeps.sendMail.mockResolvedValueOnce(undefined);

	await mailLinkedIdentity(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		{ provider: 'github', address: 'ann@example.com' },
	);

	expect(knexTracker.history.select[0]!.sql).toBe(
		'select "address" from "directus_user_emails"'
		+ ' where "user" = $1 and exists (select 1'
		+ ' from "directus_user_identities"'
		+ ' where "directus_user_identities"."email"'
		+ ' = "directus_user_emails"."id")'
		+ ' and LOWER("address") <> LOWER($2)',
	);

	expect(knexTracker.history.select[0]!.bindings).toStrictEqual([
		'ann',
		'ann@example.com',
	]);

	expect(vi.mocked(MailService).mock.calls).toStrictEqual([
		[{ knex: mockedKnex, schema: 'schema', accountability: null }],
	]);

	expect(mockedDeps.sendMail.mock.calls).toStrictEqual([[{
		to: ['ann@home.test', 'ann@work.test'],
		template: {
			name: 'identity-linked',
			language: 'en',
			data: {
				url: 'https://front.example.com/account',
				provider: 'GitHub',
				email: 'ann@example.com',
			},
			codedSubject: 'GitHub now logs in to your account',
		},
	}]]);
});

test('mailLinkedIdentity writes in the saved language (3 A)', async () => {
	knexTracker.on.select('directus_user_emails').response([
		{ address: 'ann@home.test' },
	]);

	knexTracker.on.select('directus_users').response({ language: 'fr-FR' });
	mockedDeps.sendMail.mockResolvedValueOnce(undefined);

	await mailLinkedIdentity(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		{ provider: 'github', address: 'ann@example.com' },
	);

	expect(knexTracker.history.select[1]!.sql).toBe(
		'select "language" from "directus_users" where "id" = $1 limit $2',
	);

	expect(mockedDeps.sendMail.mock.calls).toStrictEqual([[{
		to: ['ann@home.test'],
		template: {
			name: 'identity-linked',
			language: 'fr',
			data: {
				url: 'https://front.example.com/account',
				provider: 'GitHub',
				email: 'ann@example.com',
			},
			codedSubject: 'Votre compte s\'ouvre désormais avec GitHub',
		},
	}]]);
});

test.each([
	{
		acceptLanguage: 'en-US',
		savedLanguage: 'fr-FR',
		subject: 'Votre compte s\'ouvre désormais avec GitHub',
		mailLanguage: 'fr',
	},
	{
		acceptLanguage: 'fr-FR',
		savedLanguage: null,
		subject: 'GitHub now logs in to your account',
		mailLanguage: 'en',
	},
])(oneLine`
	mailLinkedIdentity writes in $mailLanguage, saved $savedLanguage, asked
	$acceptLanguage (4 A)
`, async ({ acceptLanguage, savedLanguage, subject, mailLanguage }) => {
	knexTracker.on.select('directus_user_emails').response([
		{ address: 'ann@home.test' },
	]);

	knexTracker.on.select('directus_users').response({ language: savedLanguage });
	mockedDeps.sendMail.mockResolvedValueOnce(undefined);

	await requestStore.run(
		{
			acceptLanguage,
			scopedCachePurged: { purged: [], queuedPurges: [] },
		},
		() => {
			return mailLinkedIdentity(
				{ knex: mockedKnex, schema: 'schema' } as any,
				'ann',
				{ provider: 'github', address: 'ann@example.com' },
			);
		},
	);

	expect(mockedDeps.sendMail.mock.calls).toStrictEqual([[{
		to: ['ann@home.test'],
		template: {
			name: 'identity-linked',
			language: mailLanguage,
			data: {
				url: 'https://front.example.com/account',
				provider: 'GitHub',
				email: 'ann@example.com',
			},
			codedSubject: subject,
		},
	}]]);
});

test('mailLinkedIdentity writes en over a custom template (3 A)', async () => {
	const customTemplatesPath = mkdtempSync(
		path.join(tmpdir(), 'mail-templates-'),
	);

	writeFileSync(
		path.join(customTemplatesPath, 'identity-linked.liquid'),
		'Linked {{ provider }}',
	);

	mockedDeps.env['EMAIL_TEMPLATES_PATH'] = customTemplatesPath;

	onTestFinished(() => {
		mockedDeps.env['EMAIL_TEMPLATES_PATH'] = './templates';
		rmSync(customTemplatesPath, { recursive: true });
	});

	knexTracker.on.select('directus_user_emails').response([
		{ address: 'ann@home.test' },
	]);

	knexTracker.on.select('directus_users').response({ language: 'fr-FR' });
	mockedDeps.sendMail.mockResolvedValueOnce(undefined);

	await mailLinkedIdentity(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		{ provider: 'github', address: 'ann@example.com' },
	);

	expect(mockedDeps.sendMail.mock.calls).toStrictEqual([[{
		to: ['ann@home.test'],
		template: {
			name: 'identity-linked',
			language: 'en',
			data: {
				url: 'https://front.example.com/account',
				provider: 'GitHub',
				email: 'ann@example.com',
			},
			codedSubject: 'GitHub now logs in to your account',
		},
	}]]);
});

test('mailLinkedIdentity mails nobody without another address', async () => {
	knexTracker.on.select('directus_user_emails').response([]);

	await mailLinkedIdentity(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		{ provider: 'github', address: 'ann@example.com' },
	);

	expect(MailService).not.toHaveBeenCalled();
});

test('mailLinkedIdentity logs a mail that fails', async () => {
	knexTracker.on.select('directus_user_emails').response([
		{ address: 'ann@home.test' },
	]);

	knexTracker.on.select('directus_users').response({ language: null });
	mockedDeps.sendMail.mockRejectedValueOnce(new Error('smtp down'));

	await mailLinkedIdentity(
		{ knex: mockedKnex, schema: 'schema' } as any,
		'ann',
		{ provider: 'github', address: 'ann@example.com' },
	);

	await vi.waitFor(() => {
		expect(mockedDeps.logger.error.mock.calls).toStrictEqual([
			[new Error('smtp down'), 'Could not send the linked identity mail'],
		]);
	});
});

test(oneLine`
	flagProvedAddressContact hands the contact to the oldest proved address
	(238.1 A)
`, async () => {
	knexTracker.on.select('exists').response({
		id: 'email-2',
		address: 'ann@home.test',
	});

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: null });

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['sso-1'],
			addressId: 'email-1',
			kind: 'github',
			isRemovedByOwner: true,
		},
	);

	expect(knexTracker.history.select).toMatchObject([
		{
			sql: 'select "user", "address", "contact" from "directus_user_emails"'
				+ ' where "id" = $1 limit $2',
		},
		{
			sql: 'select "id" from "directus_user_identities" where "email" = $1'
				+ ' and "id" not in ($2) limit $3',
			bindings: ['email-1', 'sso-1', 1],
		},
		{
			sql: 'select "id", "address" from "directus_user_emails"'
				+ ' where "user" = $1 and exists (select 1'
				+ ' from "directus_user_identities"'
				+ ' where "directus_user_identities"."email"'
				+ ' = "directus_user_emails"."id"'
				+ ' and "directus_user_identities"."id" not in ($2))'
				+ ' order by "date_created" asc, "id" asc limit $3',
			bindings: ['ann', 'sso-1', 1],
		},
		{
			sql: 'select "language" from "directus_users" where "id" = $1 limit $2',
		},
	]);

	expect(mockedDeps.updateEmail.mock.calls).toStrictEqual([
		['email-2', { contact: true }, { bypassEmitAction: undefined }],
	]);

	expect(vi.mocked(NotificationsService).mock.calls).toStrictEqual([
		[{ knex: mockedKnex, schema: 'schema', accountability: null }],
	]);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'Your contact email is now ann@home.test',
		message: 'You removed GitHub, the last login that verified'
			+ ' ann@work.test. Your contact email now becomes ann@home.test.',
	}, { bypassEmitAction: undefined }]]);
});

test(oneLine`
	flagProvedAddressContact keeps the contact no proved address can take
`, async () => {
	knexTracker.on.select('exists').response(undefined);

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: null });

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['sso-1'],
			addressId: 'email-1',
			kind: 'github',
			isRemovedByOwner: true,
		},
	);

	expect(mockedDeps.updateEmail).not.toHaveBeenCalled();

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'ann@work.test is no longer verified',
		message: 'You removed GitHub, the last login that verified'
			+ ' ann@work.test. Your contact email gets no mail until you verify'
			+ ' one of your addresses.',
	}, { bypassEmitAction: undefined }]]);
});

test(oneLine`
	flagProvedAddressContact tells the handed contact in a custom template
	(89 A)
`, async () => {
	const customTemplatesPath = mkdtempSync(
		path.join(tmpdir(), 'mail-templates-'),
	);

	mkdirSync(path.join(customTemplatesPath, 'fr'));

	writeFileSync(
		path.join(customTemplatesPath, 'fr', 'notification-contact-moved.liquid'),
		'{% capture subject %}Ton e-mail de contact est désormais'
		+ ' {{ nextAddress }}{% endcapture %}\n'
		+ '{% if isRemovedByOwner %}Tu as retiré{% else %}Un administrateur a'
		+ ' retiré{% endif %} {% if provider %}{{ provider }}, la dernière'
		+ ' connexion qui vérifiait {{ address }}{% else %}la vérification de'
		+ ' {{ address }}{% endif %}. Ton e-mail de contact devient'
		+ ' {{ nextAddress }}.\n',
	);

	mockedDeps.env['EMAIL_TEMPLATES_PATH'] = customTemplatesPath;

	onTestFinished(() => {
		mockedDeps.env['EMAIL_TEMPLATES_PATH'] = './templates';
		rmSync(customTemplatesPath, { recursive: true });
	});

	knexTracker.on.select('exists').response({
		id: 'email-2',
		address: 'ann@home.test',
	});

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: 'fr' });

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['sso-1'],
			addressId: 'email-1',
			kind: 'github',
			isRemovedByOwner: true,
		},
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'Ton e-mail de contact est désormais ann@home.test',
		message: 'Tu as retiré GitHub, la dernière connexion qui vérifiait'
			+ ' ann@work.test. Ton e-mail de contact devient ann@home.test.',
	}, { bypassEmitAction: undefined }]]);
});

test(oneLine`
	flagProvedAddressContact tells the unverified contact in a custom template
	(89 A)
`, async () => {
	const customTemplatesPath = mkdtempSync(
		path.join(tmpdir(), 'mail-templates-'),
	);

	mkdirSync(path.join(customTemplatesPath, 'fr'));

	writeFileSync(
		path.join(customTemplatesPath, 'fr', 'notification-contact-unproven.liquid'),
		'{% capture subject %}{{ address }} n\'est plus vérifiée{% endcapture %}\n'
		+ '{% if isRemovedByOwner %}Tu as retiré{% else %}Un administrateur a'
		+ ' retiré{% endif %} {% if provider %}{{ provider }}, la dernière'
		+ ' connexion qui vérifiait {{ address }}{% else %}la vérification de'
		+ ' {{ address }}{% endif %}. Ton e-mail de contact ne reçoit plus de'
		+ ' mail tant que tu ne vérifies pas une de tes adresses.\n',
	);

	mockedDeps.env['EMAIL_TEMPLATES_PATH'] = customTemplatesPath;

	onTestFinished(() => {
		mockedDeps.env['EMAIL_TEMPLATES_PATH'] = './templates';
		rmSync(customTemplatesPath, { recursive: true });
	});

	knexTracker.on.select('exists').response(undefined);

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: 'fr' });

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['link-1'],
			addressId: 'email-1',
			kind: 'mail-link',
			isRemovedByOwner: false,
		},
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'ann@work.test n\'est plus vérifiée',
		message: 'Un administrateur a retiré la vérification de ann@work.test.'
			+ ' Ton e-mail de contact ne reçoit plus de mail tant que tu ne'
			+ ' vérifies pas une de tes adresses.',
	}, { bypassEmitAction: undefined }]]);
});

test(oneLine`
	flagProvedAddressContact refuses to leave the contact unverified while TFA
	is on (433 A)
`, async () => {
	knexTracker.on.select('exists').response(undefined);

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);

	knexTracker.on.select('directus_users').response({
		language: null,
		tfa_secret: 'secret',
	});

	await expect(flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['link-1'],
			addressId: 'email-1',
			kind: 'mail-link',
			isRemovedByOwner: true,
		},
	)).rejects.toStrictEqual(new InvalidPayloadError({
		reason: 'The address "email-1" would stay the contact address unverified:'
			+ ' disable TFA first',
	}));

	expect(mockedDeps.createNotification).not.toHaveBeenCalled();
});

test(oneLine`
	flagProvedAddressContact hands the contact over while TFA is on (433 A)
`, async () => {
	knexTracker.on.select('exists').response({
		id: 'email-2',
		address: 'ann@home.test',
	});

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);

	knexTracker.on.select('directus_users').response({
		language: null,
		tfa_secret: 'secret',
	});

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['link-1'],
			addressId: 'email-1',
			kind: 'mail-link',
			isRemovedByOwner: true,
		},
	);

	expect(mockedDeps.updateEmail.mock.calls).toStrictEqual([
		['email-2', { contact: true }, { bypassEmitAction: undefined }],
	]);
});

test(oneLine`
	flagProvedAddressContact tells an account saving no language in its
	request's
`, async () => {
	knexTracker.on.select('exists').response({
		id: 'email-2',
		address: 'ann@home.test',
	});

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: null });

	await requestStore.run(
		{
			acceptLanguage: 'fr-FR',
			scopedCachePurged: { purged: [], queuedPurges: [] },
		},
		() => {
			return flagProvedAddressContact(
				{ knex: mockedKnex, schema: 'schema' } as any,
				{
					identityIds: ['sso-1'],
					addressId: 'email-1',
					kind: 'github',
					isRemovedByOwner: true,
				},
			);
		},
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'Votre e-mail de contact est désormais ann@home.test',
		message: 'Vous avez retiré GitHub, la dernière connexion qui vérifiait'
			+ ' ann@work.test. Votre e-mail de contact devient ann@home.test.',
	}, { bypassEmitAction: undefined }]]);
});

test(oneLine`
	flagProvedAddressContact tells the account in its saved language over
	the request's
`, async () => {
	knexTracker.on.select('exists').response(undefined);

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: 'fr-FR' });

	await requestStore.run(
		{
			acceptLanguage: 'en',
			scopedCachePurged: { purged: [], queuedPurges: [] },
		},
		() => {
			return flagProvedAddressContact(
				{ knex: mockedKnex, schema: 'schema' } as any,
				{
					identityIds: ['sso-1'],
					addressId: 'email-1',
					kind: 'github',
					isRemovedByOwner: true,
				},
			);
		},
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'ann@work.test n\'est plus vérifiée',
		message: 'Vous avez retiré GitHub, la dernière connexion qui vérifiait'
			+ ' ann@work.test. Votre e-mail de contact ne reçoit plus de mail'
			+ ' tant que vous ne vérifiez pas une de vos adresses.',
	}, { bypassEmitAction: undefined }]]);
});

test(oneLine`
	flagProvedAddressContact leaves a contact another login proves
`, async () => {
	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response({ id: 'sso-2' });

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['sso-1'],
			addressId: 'email-1',
			kind: 'github',
			isRemovedByOwner: true,
		},
	);

	expect(mockedDeps.updateEmail).not.toHaveBeenCalled();
	expect(mockedDeps.createNotification).not.toHaveBeenCalled();
});

test(oneLine`
	flagProvedAddressContact leaves an address the account did not flag
`, async () => {
	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: false,
	});

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['sso-1'],
			addressId: 'email-1',
			kind: 'github',
			isRemovedByOwner: true,
		},
	);

	expect(knexTracker.history.select).toHaveLength(1);
	expect(mockedDeps.createNotification).not.toHaveBeenCalled();
});

test(oneLine`
	flagProvedAddressContact tells the account an administrator removed the
	login
`, async () => {
	knexTracker.on.select('exists').response({
		id: 'email-2',
		address: 'ann@home.test',
	});

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: null });

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['sso-1'],
			addressId: 'email-1',
			kind: 'github',
			isRemovedByOwner: false,
		},
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'Your contact email is now ann@home.test',
		message: 'An administrator removed GitHub, the last login that verified'
			+ ' ann@work.test. Your contact email now becomes ann@home.test.',
	}, { bypassEmitAction: undefined }]]);
});

test(oneLine`
	flagProvedAddressContact names an administrator in the saved language
`, async () => {
	knexTracker.on.select('exists').response({
		id: 'email-2',
		address: 'ann@home.test',
	});

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: 'fr-FR' });

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['sso-1'],
			addressId: 'email-1',
			kind: 'github',
			isRemovedByOwner: false,
		},
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'Votre e-mail de contact est désormais ann@home.test',
		message: 'Un administrateur a retiré GitHub, la dernière connexion qui'
			+ ' vérifiait ann@work.test. Votre e-mail de contact devient'
			+ ' ann@home.test.',
	}, { bypassEmitAction: undefined }]]);
});

test(oneLine`
	flagProvedAddressContact tells a removed mail-link proof as a verification
	(242 A)
`, async () => {
	knexTracker.on.select('exists').response({
		id: 'email-2',
		address: 'ann@home.test',
	});

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: null });

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['link-1'],
			addressId: 'email-1',
			kind: 'mail-link',
			isRemovedByOwner: false,
		},
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'Your contact email is now ann@home.test',
		message: 'An administrator removed the verification of ann@work.test.'
			+ ' Your contact email now becomes ann@home.test.',
	}, { bypassEmitAction: undefined }]]);
});

test(oneLine`
	flagProvedAddressContact tells a removed verification in the saved
	language (242 A)
`, async () => {
	knexTracker.on.select('exists').response({
		id: 'email-2',
		address: 'ann@home.test',
	});

	knexTracker.on.select('directus_user_emails').response({
		user: 'ann',
		address: 'ann@work.test',
		contact: true,
	});

	knexTracker.on.select('directus_user_identities').response(undefined);
	knexTracker.on.select('directus_users').response({ language: 'fr-FR' });

	await flagProvedAddressContact(
		{ knex: mockedKnex, schema: 'schema' } as any,
		{
			identityIds: ['link-1'],
			addressId: 'email-1',
			kind: 'mail-link',
			isRemovedByOwner: false,
		},
	);

	expect(mockedDeps.createNotification.mock.calls).toStrictEqual([[{
		recipient: 'ann',
		subject: 'Votre e-mail de contact est désormais ann@home.test',
		message: 'Un administrateur a retiré la vérification de ann@work.test.'
			+ ' Votre e-mail de contact devient ann@home.test.',
	}, { bypassEmitAction: undefined }]]);
});
