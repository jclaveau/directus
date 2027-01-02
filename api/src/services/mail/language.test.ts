import fse from 'fs-extra';
import knex from 'knex';
import { createTracker, MockClient } from 'knex-mock-client';
import { afterEach, expect, test, vi } from 'vitest';
import { requestStore } from '../../utils/request-store.js';
import {
	pickMailLanguage,
	readMailLanguage,
	translateTemplateMail,
} from './language.js';

const { loggerWarn } = vi.hoisted(() => {
	return { loggerWarn: vi.fn() };
});

vi.mock('@directus/env', () => {
	return {
		useEnv: vi.fn().mockReturnValue({ EMAIL_TEMPLATES_PATH: '/srv/templates' }),
	};
});

vi.mock('../../logger/index.js', () => {
	return { useLogger: vi.fn().mockReturnValue({ warn: loggerWarn }) };
});

const database = knex({ client: MockClient });
const tracker = createTracker(database);

afterEach(() => {
	tracker.reset();
	loggerWarn.mockClear();
	vi.restoreAllMocks();
});

test.each([
	{ acceptLanguage: 'fr-FR', savedLanguage: null, mailLanguage: 'fr' },
	{ acceptLanguage: 'fr', savedLanguage: null, mailLanguage: 'fr' },
	{ acceptLanguage: 'FR-ca', savedLanguage: null, mailLanguage: 'fr' },
	{ acceptLanguage: 'en-US', savedLanguage: 'fr-FR', mailLanguage: 'en' },
	{ acceptLanguage: 'fr-FR', savedLanguage: 'en-US', mailLanguage: 'fr' },
	{ acceptLanguage: 'de-DE', savedLanguage: null, mailLanguage: 'en' },
	{ acceptLanguage: 'de-DE', savedLanguage: 'fr-FR', mailLanguage: 'fr' },
	{ acceptLanguage: 'de-DE, fr;q=0.5', savedLanguage: null, mailLanguage: 'fr' },
	{ acceptLanguage: 'en;q=0.4, fr;q=0.8', savedLanguage: null, mailLanguage: 'fr' },
	{ acceptLanguage: 'fr;q=0, en', savedLanguage: null, mailLanguage: 'en' },
	{ acceptLanguage: 'fr;q=high', savedLanguage: null, mailLanguage: 'en' },
	{ acceptLanguage: '*', savedLanguage: 'fr-FR', mailLanguage: 'fr' },
	{ acceptLanguage: undefined, savedLanguage: 'fr-FR', mailLanguage: 'fr' },
	{ acceptLanguage: undefined, savedLanguage: 'de-DE', mailLanguage: 'en' },
	{ acceptLanguage: undefined, savedLanguage: null, mailLanguage: 'en' },
])(
	'pickMailLanguage: $acceptLanguage, saved $savedLanguage → $mailLanguage',
	({ acceptLanguage, savedLanguage, mailLanguage }) => {
		const pickedLanguage = requestStore.run(
			{
				acceptLanguage,
				scopedCachePurged: { purged: [], queuedPurges: [] },
			},
			() => pickMailLanguage(savedLanguage),
		);

		expect(pickedLanguage).toBe(mailLanguage);
	},
);

test.each([
	{
		acceptLanguage: 'fr;q=abc',
		savedLanguage: null,
		mailLanguage: 'en',
		warning: 'Accept-Language "fr;q=abc" has a malformed q-value',
	},
	{
		acceptLanguage: 'fr;q=1.5',
		savedLanguage: null,
		mailLanguage: 'en',
		warning: 'Accept-Language "fr;q=1.5" has a malformed q-value',
	},
	{
		acceptLanguage: 'fr;q=, en',
		savedLanguage: null,
		mailLanguage: 'en',
		warning: 'Accept-Language "fr;q=, en" has a malformed q-value',
	},
	{
		acceptLanguage: 'de, fr;q=abc',
		savedLanguage: 'fr-FR',
		mailLanguage: 'fr',
		warning: 'Accept-Language "de, fr;q=abc" has a malformed q-value',
	},
])(
	'pickMailLanguage passes over $acceptLanguage, warning (4 A)',
	({ acceptLanguage, savedLanguage, mailLanguage, warning }) => {
		const pickedLanguage = requestStore.run(
			{
				acceptLanguage,
				scopedCachePurged: { purged: [], queuedPurges: [] },
			},
			() => pickMailLanguage(savedLanguage),
		);

		expect(pickedLanguage).toBe(mailLanguage);
		expect(loggerWarn.mock.calls).toStrictEqual([[warning]]);
	},
);

test('pickMailLanguage does not warn of well-formed q-values', () => {
	requestStore.run(
		{
			acceptLanguage: 'de-DE, fr;q=0.5, en;Q=1.000',
			scopedCachePurged: { purged: [], queuedPurges: [] },
		},
		() => pickMailLanguage(null),
	);

	expect(loggerWarn.mock.calls).toStrictEqual([]);
});

test('pickMailLanguage writes in the saved language outside a request', () => {
	expect(pickMailLanguage('fr-FR')).toBe('fr');
});

test('readMailLanguage reads no user given a language in the request', async () => {
	const pickedLanguage = await requestStore.run(
		{
			acceptLanguage: 'fr-FR',
			scopedCachePurged: { purged: [], queuedPurges: [] },
		},
		() => readMailLanguage(database, 'user-1'),
	);

	expect(pickedLanguage).toBe('fr');
	expect(tracker.history.all).toEqual([]);
});

test.each([
	{ acceptLanguage: undefined, savedLanguage: 'fr-FR', mailLanguage: 'fr' },
	{ acceptLanguage: 'de-DE', savedLanguage: 'fr-FR', mailLanguage: 'fr' },
	{ acceptLanguage: undefined, savedLanguage: null, mailLanguage: 'en' },
])(
	'readMailLanguage: $acceptLanguage, saved $savedLanguage → $mailLanguage',
	async ({ acceptLanguage, savedLanguage, mailLanguage }) => {
		tracker.on
			.select('"directus_users"')
			.response({ language: savedLanguage });

		const pickedLanguage = await requestStore.run(
			{
				acceptLanguage,
				scopedCachePurged: { purged: [], queuedPurges: [] },
			},
			() => readMailLanguage(database, 'user-1'),
		);

		expect(pickedLanguage).toBe(mailLanguage);

		expect(tracker.history.select).toEqual([
			expect.objectContaining({
				sql: 'select "language" from "directus_users" where "id" = ? limit ?',
				bindings: ['user-1', 1],
			}),
		]);
	},
);

test('readMailLanguage writes in en for a user it does not find', async () => {
	tracker.on
		.select('"directus_users"')
		.response(undefined);

	const pickedLanguage = await readMailLanguage(database, 'user-1');

	expect(pickedLanguage).toBe('en');
});

test.each([
	{
		language: 'fr' as const,
		customTemplatePaths: [] as string[],
		translatedMail: {
			template: {
				name: 'account-mail',
				language: 'fr',
				data: { url: 'https://front.example.com' },
				codedSubject: 'Votre compte',
			},
		},
	},
	{
		// 3 A: a custom template has no French text
		language: 'fr' as const,
		customTemplatePaths: ['/srv/templates/account-mail.liquid'],
		translatedMail: {
			template: {
				name: 'account-mail',
				language: 'en',
				data: { url: 'https://front.example.com' },
				codedSubject: 'Your account',
			},
		},
	},
	{
		// 53 A: a custom fr/ template is the French text
		language: 'fr' as const,
		customTemplatePaths: [
			'/srv/templates/fr/account-mail.liquid',
			'/srv/templates/account-mail.liquid',
		],
		translatedMail: {
			template: {
				name: 'account-mail',
				language: 'fr',
				data: { url: 'https://front.example.com' },
				codedSubject: 'Votre compte',
			},
		},
	},
	{
		language: 'en' as const,
		customTemplatePaths: ['/srv/templates/fr/account-mail.liquid'],
		translatedMail: {
			template: {
				name: 'account-mail',
				language: 'en',
				data: { url: 'https://front.example.com' },
				codedSubject: 'Your account',
			},
		},
	},
])(
	'translateTemplateMail: $language, custom templates $customTemplatePaths',
	async ({ language, customTemplatePaths, translatedMail }) => {
		vi.spyOn(fse, 'pathExists').mockImplementation((
			async (filePath: string) => customTemplatePaths.includes(filePath)
		) as any);

		expect(await translateTemplateMail({
			templateName: 'account-mail',
			language,
			subjects: { en: 'Your account', fr: 'Votre compte' },
			data: { url: 'https://front.example.com' },
		})).toStrictEqual(translatedMail);
	},
);

test('translateTemplateMail gives data the language of the template', async () => {
	vi.spyOn(fse, 'pathExists').mockImplementation((
		async (filePath: string) => filePath === '/srv/templates/account-mail.liquid'
	) as any);

	expect(await translateTemplateMail({
		templateName: 'account-mail',
		language: 'fr',
		subjects: { en: 'Your account', fr: 'Votre compte' },
		data: (templateLanguage) => ({ providers: `GitHub (${templateLanguage})` }),
	})).toStrictEqual({
		template: {
			name: 'account-mail',
			language: 'en',
			data: { providers: 'GitHub (en)' },
			codedSubject: 'Your account',
		},
	});
});
