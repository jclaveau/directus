import { useLogger } from "../../logger/index.js";
import { requestStore } from "../../utils/request-store.js";
import { useEnv } from "@directus/env";
import path from "node:path";
import fse from "fs-extra";

//#region src/services/mail/language.ts
const MAIL_LANGUAGES = ["en", "fr"];
/** RFC 9110 `qvalue`: 0 to 1, three decimals at most */
const QVALUE_PATTERN = /^(0(\.\d{0,3})?|1(\.0{0,3})?)$/;
const env = useEnv();
const logger = useLogger();
/**
* 3 A: the language of the request that triggers the mail, else the
* recipient's saved `language`, else en. 2 A: `fr-FR` picks fr, and a language
* the mails have no text in is passed over, as content negotiation does.
*/
function pickMailLanguage(savedLanguage) {
	return negotiateAcceptLanguage(requestStore.getStore()?.acceptLanguage) ?? toMailLanguage(savedLanguage) ?? "en";
}
/** pickMailLanguage, reading the saved language when the request names none */
async function readMailLanguage(knex, userId) {
	const requestLanguage = negotiateAcceptLanguage(requestStore.getStore()?.acceptLanguage);
	if (requestLanguage !== null) return requestLanguage;
	return readSavedMailLanguage(knex, userId);
}
/**
* 4 A: an alert to an account holder (held address, linked identity) goes in
* the holder's saved `language`, else en: someone else may send the request.
*/
function pickSavedMailLanguage(savedLanguage) {
	return toMailLanguage(savedLanguage) ?? "en";
}
/** pickSavedMailLanguage of the account `userId` */
async function readSavedMailLanguage(knex, userId) {
	return pickSavedMailLanguage((await knex.select("language").from("directus_users").where("id", userId).first())?.language);
}
/**
* 3 A: a custom EMAIL_TEMPLATES_PATH template has no French copy, so its whole
* mail goes in en, subject included.
*/
async function readTemplateLanguage(templateName, mailLanguage) {
	if (mailLanguage === "en") return "en";
	const customTemplatePath = path.resolve(env["EMAIL_TEMPLATES_PATH"], `${templateName}.liquid`);
	return await fse.pathExists(customTemplatePath) ? "en" : mailLanguage;
}
/**
* `de-DE, fr;q=0.8` → `fr`: the first language with a text, by quality. A
* range of quality 0 is not acceptable; one with a malformed quality is passed
* over with a warning, never refused (4 A).
*/
function negotiateAcceptLanguage(acceptLanguage) {
	if (acceptLanguage === void 0) return null;
	const languageRanges = acceptLanguage.split(",").map((rangeText) => {
		const [languageTag, ...rangeParams] = rangeText.split(";");
		const qualityText = rangeParams.map((rangeParam) => rangeParam.trim().toLowerCase()).find((rangeParam) => rangeParam.startsWith("q="))?.slice(2);
		return {
			mailLanguage: toMailLanguage(languageTag?.trim()),
			quality: qualityText === void 0 ? 1 : Number(qualityText),
			hasMalformedQuality: qualityText !== void 0 && !QVALUE_PATTERN.test(qualityText)
		};
	});
	if (languageRanges.some((languageRange) => languageRange.hasMalformedQuality)) logger.warn(`Accept-Language ${JSON.stringify(acceptLanguage)} has a malformed q-value`);
	return languageRanges.filter((languageRange) => {
		return !languageRange.hasMalformedQuality && languageRange.quality > 0;
	}).sort((rangeA, rangeB) => rangeB.quality - rangeA.quality).find((languageRange) => languageRange.mailLanguage !== null)?.mailLanguage ?? null;
}
/** `fr-FR` → `fr`; `*`, `de-DE` or no language → null */
function toMailLanguage(languageTag) {
	const primaryTag = languageTag?.split("-")[0]?.toLowerCase();
	return MAIL_LANGUAGES.find((mailLanguage) => {
		return mailLanguage === primaryTag;
	}) ?? null;
}

//#endregion
export { pickMailLanguage, pickSavedMailLanguage, readMailLanguage, readSavedMailLanguage, readTemplateLanguage };