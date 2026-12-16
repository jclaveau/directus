import type { Knex } from 'knex';
import { requestStore } from '../../utils/request-store.js';

/** The languages the fork's own mails have a text in */
export type MailLanguage = 'en' | 'fr';

const MAIL_LANGUAGES: MailLanguage[] = ['en', 'fr'];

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

	const userRow: { language: string | null } | undefined = await knex
		.select('language')
		.from('directus_users')
		.where('id', userId)
		.first();

	return toMailLanguage(userRow?.language) ?? 'en';
}

/**
 * `de-DE, fr;q=0.8` → `fr`: the first language with a text, by quality. A
 * range of quality 0, or one whose quality is no number, is not acceptable.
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

		return {
			mailLanguage: toMailLanguage(languageTag?.trim()),
			quality: qualityParam === undefined
				? 1
				: Number(qualityParam.slice(2)),
		};
	});

	const preferredRange = languageRanges
		.filter((languageRange) => languageRange.quality > 0)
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
