import { useEnv } from '@directus/env';
import { InvalidPayloadError } from '@directus/errors';
import fse from 'fs-extra';
import { Context, Liquid } from 'liquidjs';
import path from 'node:path';
import { readCapturedSubject } from './captured-subject.js';
import { type MailLanguage, readTemplateLanguage } from './language.js';

/** The subject and message of a `directus_notifications` row */
export type NotificationText = { subject: string; message: string };

const env = useEnv();

/**
 * 89 A: a notification takes its text from its EMAIL_TEMPLATES_PATH template,
 * in the language a mail would take it in (53 A, 3 A): the template's
 * `{% capture subject %}` is the subject, its rendered text the message.
 * Without a custom template, or a captured subject, the coded text stays.
 *
 * @throws InvalidPayloadError when the template renders no message
 */
export async function translateTemplateNotification({
	templateName,
	language,
	data,
	describeCodedNotification,
}: {
	templateName: string;
	language: MailLanguage;
	data: Record<string, unknown>;
	describeCodedNotification: (
		templateLanguage: MailLanguage,
	) => NotificationText;
}): Promise<NotificationText> {
	const templateLanguage = await readTemplateLanguage(templateName, language);
	const codedNotification = describeCodedNotification(templateLanguage);

	const customTemplatesDirectory = path.resolve(
		env['EMAIL_TEMPLATES_PATH'] as string,
	);

	const templateDirectories = templateLanguage === 'fr'
		? [path.join(customTemplatesDirectory, 'fr'), customTemplatesDirectory]
		: [customTemplatesDirectory];

	const templatePath = path.join(
		templateDirectories[0]!,
		`${templateName}.liquid`,
	);

	if (!await fse.pathExists(templatePath)) {
		return codedNotification;
	}

	const templateEngine = new Liquid({
		root: templateDirectories,
		extname: '.liquid',
	});

	const renderContext = new Context(data, templateEngine.options);

	const renderedText: string = await templateEngine.parseAndRender(
		await fse.readFile(templatePath, 'utf8'),
		renderContext,
	);

	const trimmedMessage = renderedText.trim();

	if (trimmedMessage === '') {
		throw new InvalidPayloadError({
			reason: `Template ${JSON.stringify(templatePath)} sets an empty message`,
		});
	}

	return {
		subject: readCapturedSubject(renderContext, templatePath)
			?? codedNotification.subject,
		message: trimmedMessage,
	};
}
