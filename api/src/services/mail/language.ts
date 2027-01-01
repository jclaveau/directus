import { useEnv } from '@directus/env';
import fse from 'fs-extra';
import type { Knex } from 'knex';
import path from 'node:path';
import { useLogger } from '../../logger/index.js';
import { requestStore } from '../../utils/request-store.js';

/** The languages the fork's own mails have a text in */
export type MailLanguage = 'en' | 'fr';

export type TranslatedMail = {
	template: {
		name: string;
		language: MailLanguage;
		data: Record<string, any>;
		codedSubject: string;
	};
};

const MAIL_LANGUAGES: MailLanguage[] = ['en', 'fr'];

/** RFC 9110 `qvalue`: 0 to 1, three decimals at most */
const QVALUE_PATTERN = /^(0(\.\d{0,3})?|1(\.0{0,3})?)$/;

const env = useEnv();
const logger = useLogger();

/**
 * 3 A: the language of the request that triggers the mail, else the
 * recipient's saved `language`, else en. 2 A: `fr-FR` picks fr, and a language
 * the mails have no text in is passed over, as content negotiation does.
 */
export function pickMailLanguage(
	savedLanguage: string | null | undefined,
): MailLanguage {
	return negotiateAcceptLanguage(requestStore.getStore()?.acceptLanguage)
		?? toMailLanguage(savedLanguage)
		?? 'en';
}

/** pickMailLanguage, reading the saved language when the request names none */
export async function readMailLanguage(
	knex: Knex,
	userId: string,
): Promise<MailLanguage> {
	const requestLanguage = negotiateAcceptLanguage(
		requestStore.getStore()?.acceptLanguage,
	);

	if (requestLanguage !== null) {
		return requestLanguage;
	}

	return readSavedMailLanguage(knex, userId);
}

/**
 * 4 A: an alert to an account holder (held address, linked identity) goes in
 * the holder's saved `language`, else en: someone else may send the request.
 */
export function pickSavedMailLanguage(
	savedLanguage: string | null | undefined,
): MailLanguage {
	return toMailLanguage(savedLanguage) ?? 'en';
}

/**
 * 238.1: a notification to an account goes in its saved `language`, else the
 * language of the request that triggers it, else en.
 */
export function pickNotificationLanguage(
	savedLanguage: string | null | undefined,
): MailLanguage {
	return toMailLanguage(savedLanguage)
		?? negotiateAcceptLanguage(requestStore.getStore()?.acceptLanguage)
		?? 'en';
}

/** pickNotificationLanguage of the account `userId` */
export async function readNotificationLanguage(
	knex: Knex,
	userId: string,
): Promise<MailLanguage> {
	return pickNotificationLanguage(await readSavedLanguage(knex, userId));
}

/** pickSavedMailLanguage of the account `userId` */
export async function readSavedMailLanguage(
	knex: Knex,
	userId: string,
): Promise<MailLanguage> {
	return pickSavedMailLanguage(await readSavedLanguage(knex, userId));
}

async function readSavedLanguage(
	knex: Knex,
	userId: string,
): Promise<string | null | undefined> {
	const userRow: { language: string | null } | undefined = await knex
		.select('language')
		.from('directus_users')
		.where('id', userId)
		.first();

	return userRow?.language;
}

/**
 * 53 A: a custom EMAIL_TEMPLATES_PATH/fr/ template is the French text. 3 A: a
 * custom EMAIL_TEMPLATES_PATH template with no fr/ copy has no French text, so
 * its whole mail goes in en, subject included.
 */
export async function readTemplateLanguage(
	templateName: string,
	mailLanguage: MailLanguage,
): Promise<MailLanguage> {
	if (mailLanguage === 'en') {
		return 'en';
	}

	const customTemplatesDirectory = env['EMAIL_TEMPLATES_PATH'] as string;
	const templateFileName = `${templateName}.liquid`;

	if (await fse.pathExists(
		path.resolve(customTemplatesDirectory, mailLanguage, templateFileName),
	)) {
		return mailLanguage;
	}

	return await fse.pathExists(
		path.resolve(customTemplatesDirectory, templateFileName),
	)
		? 'en'
		: mailLanguage;
}

/**
 * The subject and template of a mail, both in the language its template has a
 * text in. `data` takes that language when it holds texts of its own.
 */
export async function translateTemplateMail({
	templateName,
	language,
	subjects,
	data,
}: {
	templateName: string;
	language: MailLanguage;
	subjects: Record<MailLanguage, string>;
	data:
		| Record<string, any>
		| ((templateLanguage: MailLanguage) => Record<string, any>);
}): Promise<TranslatedMail> {
	const templateLanguage = await readTemplateLanguage(templateName, language);

	return {
		template: {
			name: templateName,
			language: templateLanguage,
			data: typeof data === 'function'
				? data(templateLanguage)
				: data,
			codedSubject: subjects[templateLanguage],
		},
	};
}

/**
 * `de-DE, fr;q=0.8` → `fr`: the first language with a text, by quality. A
 * range of quality 0 is not acceptable; one with a malformed quality is passed
 * over with a warning, never refused (4 A).
 */
function negotiateAcceptLanguage(
	acceptLanguage: string | undefined,
): MailLanguage | null {
	if (acceptLanguage === undefined) {
		return null;
	}

	const languageRanges = acceptLanguage.split(',').map((rangeText) => {
		const [languageTag, ...rangeParams] = rangeText.split(';');

		const qualityParam = rangeParams
			.map((rangeParam) => rangeParam.trim().toLowerCase())
			.find((rangeParam) => rangeParam.startsWith('q='));

		const qualityText = qualityParam?.slice(2);

		return {
			mailLanguage: toMailLanguage(languageTag?.trim()),
			quality: qualityText === undefined
				? 1
				: Number(qualityText),
			hasMalformedQuality: qualityText !== undefined
				&& !QVALUE_PATTERN.test(qualityText),
		};
	});

	if (languageRanges.some((languageRange) => languageRange.hasMalformedQuality)) {
		logger.warn(
			`Accept-Language ${JSON.stringify(acceptLanguage)} has a malformed q-value`,
		);
	}

	const preferredRange = languageRanges
		.filter((languageRange) => {
			return !languageRange.hasMalformedQuality && languageRange.quality > 0;
		})
		.sort((rangeA, rangeB) => rangeB.quality - rangeA.quality)
		.find((languageRange) => languageRange.mailLanguage !== null);

	return preferredRange?.mailLanguage ?? null;
}

/** `fr-FR` → `fr`; `*`, `de-DE` or no language → null */
function toMailLanguage(
	languageTag: string | null | undefined,
): MailLanguage | null {
	const primaryTag = languageTag?.split('-')[0]?.toLowerCase();

	return MAIL_LANGUAGES.find((mailLanguage) => {
		return mailLanguage === primaryTag;
	}) ?? null;
}
