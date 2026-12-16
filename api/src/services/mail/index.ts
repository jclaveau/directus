import { useEnv } from '@directus/env';
import { InvalidPayloadError } from '@directus/errors';
import type { AbstractServiceOptions, Accountability, SchemaOverview } from '@directus/types';
import { isObject } from '@directus/utils';
import fse from 'fs-extra';
import type { Knex } from 'knex';
import { Liquid } from 'liquidjs';
import type { SendMailOptions, Transporter } from 'nodemailer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import getDatabase from '../../database/index.js';
import emitter from '../../emitter.js';
import { useLogger } from '../../logger/index.js';
import getMailer from '../../mailer.js';
import { Url } from '../../utils/url.js';
import type { MailLanguage } from './language.js';

const env = useEnv();
const logger = useLogger();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 3 A: a project without a logo shows the Scalabus one, carried by the mail
const SCALABUS_LOGO_SRC = 'cid:scalabus-logo';

const SCALABUS_LOGO_ATTACHMENT = {
	filename: 'scalabus-logo.png',
	path: path.resolve(__dirname, 'img', 'scalabus-logo.png'),
	cid: 'scalabus-logo',
};

const liquidEngine = new Liquid({
	root: [
		path.resolve(env['EMAIL_TEMPLATES_PATH']),
		path.resolve(__dirname, 'templates'),
	],
	extname: '.liquid',
});

// A custom `base.liquid` lays out the French mails too
const frenchLiquidEngine = new Liquid({
	root: [
		path.resolve(env['EMAIL_TEMPLATES_PATH']),
		path.resolve(__dirname, 'templates', 'fr'),
		path.resolve(__dirname, 'templates'),
	],
	extname: '.liquid',
});

export type EmailOptions = SendMailOptions & {
	template?: {
		name: string;
		data: Record<string, any>;
		/** The text of a system template, en when not given */
		language?: MailLanguage;
	};
};

export class MailService {
	schema: SchemaOverview;
	accountability: Accountability | null;
	knex: Knex;
	mailer: Transporter;

	constructor(opts: AbstractServiceOptions) {
		this.schema = opts.schema;
		this.accountability = opts.accountability || null;
		this.knex = opts?.knex || getDatabase();
		this.mailer = getMailer();

		if (env['EMAIL_VERIFY_SETUP']) {
			this.mailer.verify((error) => {
				if (error) {
					logger.warn(`Email connection failed:`);
					logger.warn(error);
				}
			});
		}
	}

	async send<T>(options: EmailOptions): Promise<T | null> {
		const payload = await emitter.emitFilter(`email.send`, options, {});

		if (!payload) return null;

		const { template, ...emailOptions } = payload;

		let { html } = options;
		let { attachments } = emailOptions;

		const defaultTemplateData = await this.getDefaultTemplateData();

		if (isObject(emailOptions.from) && (!emailOptions.from.name || !emailOptions.from.address)) {
			throw new InvalidPayloadError({ reason: 'A name and address property are required in the "from" object' });
		}

		const from: SendMailOptions['from'] = isObject(emailOptions.from)
			? emailOptions.from
			: {
					name: defaultTemplateData.projectName,
					address: (emailOptions.from as string) || env['EMAIL_FROM'],
				};

		if (template) {
			let templateData = template.data;

			templateData = {
				...defaultTemplateData,
				...templateData,
			};

			html = await this.renderTemplate(
				template.name,
				templateData,
				template.language ?? 'en',
			);

			if (templateData['projectLogo'] === SCALABUS_LOGO_SRC) {
				attachments = [...attachments ?? [], SCALABUS_LOGO_ATTACHMENT];
			}
		}

		if (typeof html === 'string') {
			// Some email clients start acting funky when line length exceeds 75 characters. See #6074
			html = html
				.split('\n')
				.map((line) => line.trim())
				.join('\n');
		}

		const attachmentOptions = attachments === undefined
			? {}
			: { attachments };

		const info = await this.mailer.sendMail({
			...emailOptions,
			from,
			html,
			...attachmentOptions,
		});

		return info;
	}

	private async renderTemplate(
		template: string,
		variables: Record<string, any>,
		mailLanguage: MailLanguage,
	) {
		const customTemplatePath = path.resolve(
			env['EMAIL_TEMPLATES_PATH'],
			`${template}.liquid`,
		);

		const systemTemplatePath = mailLanguage === 'fr'
			? path.join(__dirname, 'templates', 'fr', `${template}.liquid`)
			: path.join(__dirname, 'templates', `${template}.liquid`);

		const isCustomTemplate = await fse.pathExists(customTemplatePath);

		const templatePath = isCustomTemplate
			? customTemplatePath
			: systemTemplatePath;

		if ((await fse.pathExists(templatePath)) === false) {
			throw new InvalidPayloadError({ reason: `Template "${template}" doesn't exist` });
		}

		const templateString = await fse.readFile(templatePath, 'utf8');

		// A custom template keeps its own text, whatever the language
		const templateEngine = mailLanguage === 'fr' && !isCustomTemplate
			? frenchLiquidEngine
			: liquidEngine;

		const html = await templateEngine.parseAndRender(templateString, variables);

		return html;
	}

	private async getDefaultTemplateData() {
		const projectInfo = await this.knex
			.select(['project_name', 'project_logo', 'project_color', 'project_url'])
			.from('directus_settings')
			.first();

		return {
			// 222 A: the fork mails under its own name, not Directus's
			projectName: projectInfo?.project_name || 'Scalabus',
			projectColor: projectInfo?.project_color || '#171717',
			projectLogo: getProjectLogoURL(projectInfo?.project_logo),
			projectUrl: projectInfo?.project_url || '',
		};

		function getProjectLogoURL(logoID?: string) {
			if (!logoID) {
				return SCALABUS_LOGO_SRC;
			}

			return new Url(env['PUBLIC_URL'])
				.addPath('assets', logoID)
				.toString();
		}
	}
}
