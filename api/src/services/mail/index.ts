import { useEnv } from '@directus/env';
import { InvalidPayloadError } from '@directus/errors';
import type { AbstractServiceOptions, Accountability, SchemaOverview } from '@directus/types';
import { isObject } from '@directus/utils';
import fse from 'fs-extra';
import type { Knex } from 'knex';
import {
	AssignTag,
	BlockTag,
	CaptureTag,
	Context,
	type Emitter,
	IncludeTag,
	LayoutTag,
	Liquid,
} from 'liquidjs';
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

// 53 A: a custom `fr/base.liquid`, else a custom `base.liquid`, lays out the
// French mails
const frenchLiquidEngine = new Liquid({
	root: [
		path.resolve(env['EMAIL_TEMPLATES_PATH'], 'fr'),
		path.resolve(env['EMAIL_TEMPLATES_PATH']),
		path.resolve(__dirname, 'templates', 'fr'),
		path.resolve(__dirname, 'templates'),
	],
	extname: '.liquid',
});

// 443 A: a custom base laid out under a template never sets its subject;
// its tags put back the subject they found, the child's own capture stays
const customBasePaths = [
	path.resolve(env['EMAIL_TEMPLATES_PATH'], 'base.liquid'),
	path.resolve(env['EMAIL_TEMPLATES_PATH'], 'fr', 'base.liquid'),
];

// 445 A: the subject a block of the template itself set while a custom base
// tag rendered, put back over the one that tag restores
const childBlockSubjects = new WeakMap<Context, { subject: unknown }>();

// 445 A: the `subject` writes of a render, a write of the value already set
// included, the ones a `block.super` renders left out
const subjectWriteCounts = new WeakMap<Context, number>();

function countSubjectWrite(renderContext: Context): void {
	subjectWriteCounts.set(
		renderContext,
		(subjectWriteCounts.get(renderContext) ?? 0) + 1,
	);
}

function* keepSubjectOutOfCustomBase<Rendered>(
	templateFile: string | undefined,
	renderContext: Context,
	tagRender: Generator<unknown, Rendered, unknown>,
) {
	if (templateFile === undefined || !customBasePaths.includes(templateFile)) {
		return yield* tagRender;
	}

	const bottomScope = renderContext.bottom() as Record<string, unknown>;
	const hadSubject = Object.hasOwn(bottomScope, 'subject');
	const subjectBefore = bottomScope['subject'];
	const childBlockSubjectBefore = childBlockSubjects.get(renderContext);
	const tagOutput = yield* tagRender;
	const childBlockSubjectAfter = childBlockSubjects.get(renderContext);

	if (childBlockSubjectAfter !== childBlockSubjectBefore
		&& childBlockSubjectAfter !== undefined) {
		bottomScope['subject'] = childBlockSubjectAfter.subject;
	}
	else if (hadSubject) {
		bottomScope['subject'] = subjectBefore;
	}
	else {
		delete bottomScope['subject'];
	}

	return tagOutput;
}

function* recordChildBlockSubject(
	renderContext: Context,
	blockRender: Generator<unknown, unknown, unknown>,
) {
	const bottomScope = renderContext.bottom() as Record<string, unknown>;
	const subjectWritesBefore = subjectWriteCounts.get(renderContext);
	const blockOutput = yield* blockRender;

	const hasBlockSetSubject = Object.hasOwn(bottomScope, 'subject')
		&& subjectWriteCounts.get(renderContext) !== subjectWritesBefore;

	if (hasBlockSetSubject) {
		childBlockSubjects.set(renderContext, { subject: bottomScope['subject'] });
	}

	return blockOutput;
}

class CustomBaseSubjectRestoringAssignTag extends AssignTag {
	override *render(renderContext: Context) {
		yield* keepSubjectOutOfCustomBase(
			this.token.file,
			renderContext,
			super.render(renderContext),
		);

		// liquidjs keeps the assigned name private
		if (Reflect.get(this, 'key') === 'subject') {
			countSubjectWrite(renderContext);
		}
	}
}

class CustomBaseSubjectRestoringCaptureTag extends CaptureTag {
	override *render(renderContext: Context) {
		// a capture of another name may hold a child's block capturing the subject
		yield* keepSubjectOutOfCustomBase(
			this.variable === 'subject'
				? this.token.file
				: undefined,
			renderContext,
			super.render(renderContext),
		);

		if (this.variable === 'subject') {
			countSubjectWrite(renderContext);
		}
	}
}

// a partial the custom base includes, and the partials it includes in turn
class CustomBaseSubjectRestoringIncludeTag extends IncludeTag {
	override *render(renderContext: Context, tagEmitter: Emitter) {
		return yield* keepSubjectOutOfCustomBase(
			this.token.file,
			renderContext,
			super.render(renderContext, tagEmitter),
		);
	}
}

// 445 A: the template a custom base lays itself out under, and what it pulls in
class CustomBaseSubjectRestoringLayoutTag extends LayoutTag {
	override *render(renderContext: Context, tagEmitter: Emitter) {
		return yield* keepSubjectOutOfCustomBase(
			this.token.file,
			renderContext,
			super.render(renderContext, tagEmitter),
		);
	}
}

type BlockRender = (
	superBlock: unknown,
	blockEmitter: Emitter,
) => Generator<unknown, unknown, unknown>;

type SuperBlockRender = (blockEmitter: Emitter) => unknown;

// 445 A: the layout's own block content a `block.super` renders is no write
// of the template's block
function uncountSuperBlockWrites(
	renderContext: Context,
	superBlock: unknown,
): void {
	const superBlockDrop = superBlock as {
		superBlockRender?: SuperBlockRender;
	} | undefined;

	const superBlockRender = superBlockDrop?.superBlockRender;

	if (superBlockDrop === undefined || superBlockRender === undefined) {
		return;
	}

	superBlockDrop.superBlockRender = function* (blockEmitter) {
		const subjectWritesBefore = subjectWriteCounts.get(renderContext);
		const superBlockOutput: unknown = yield superBlockRender(blockEmitter);

		if (subjectWritesBefore === undefined) {
			subjectWriteCounts.delete(renderContext);
		}
		else {
			subjectWriteCounts.set(renderContext, subjectWritesBefore);
		}

		return superBlockOutput;
	};
}

// 445 A: a block of the template itself, parsed from a string so of no file,
// keeps the subject it sets in a custom base's layout
class ChildSubjectRecordingBlockTag extends BlockTag {
	override *render(renderContext: Context, tagEmitter: Emitter) {
		if (this.token.file !== undefined) {
			return yield* super.render(renderContext, tagEmitter);
		}

		const storedBlocks = renderContext.getRegister('blocks', {}) as Record<
			string,
			BlockRender | undefined
		>;

		const storedBlockRenderBefore = storedBlocks[this.block];

		yield* recordChildBlockSubject(
			renderContext,
			super.render(renderContext, tagEmitter),
		);

		const storedBlockRender = storedBlocks[this.block];

		// the layout renders a stored block later, in the custom base
		if (storedBlockRender !== undefined
			&& storedBlockRender !== storedBlockRenderBefore) {
			storedBlocks[this.block] = function* (superBlock, blockEmitter) {
				uncountSuperBlockWrites(renderContext, superBlock);

				return yield* recordChildBlockSubject(
					renderContext,
					storedBlockRender(superBlock, blockEmitter),
				);
			};
		}
	}
}

for (const templateEngine of [liquidEngine, frenchLiquidEngine]) {
	templateEngine.registerTag('assign', CustomBaseSubjectRestoringAssignTag);
	templateEngine.registerTag('capture', CustomBaseSubjectRestoringCaptureTag);
	templateEngine.registerTag('include', CustomBaseSubjectRestoringIncludeTag);
	templateEngine.registerTag('layout', CustomBaseSubjectRestoringLayoutTag);
	templateEngine.registerTag('block', ChildSubjectRecordingBlockTag);
}

export type EmailOptions = SendMailOptions & {
	template?: {
		name: string;
		data: Record<string, any>;
		/** The text of a system template, en when not given */
		language?: MailLanguage;
		/** 434 B: the subject when neither the caller nor the template sets one */
		codedSubject?: string;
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

			const renderedTemplate = await this.renderTemplate(
				template.name,
				templateData,
				template.language ?? 'en',
			);

			html = renderedTemplate.html;

			// 434 B: a given subject, else the custom template's, else the coded one
			const templateSubject = renderedTemplate.subject ?? template.codedSubject;

			const hasGivenSubject = typeof emailOptions.subject === 'string'
				&& emailOptions.subject.trim() !== '';

			if (!hasGivenSubject && templateSubject !== undefined) {
				emailOptions.subject = templateSubject;
			}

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
		const customTemplatesDirectory = path.resolve(env['EMAIL_TEMPLATES_PATH']);
		const systemTemplatesDirectory = path.join(__dirname, 'templates');
		const templateFileName = `${template}.liquid`;
		const customTemplatePath = path.join(customTemplatesDirectory, templateFileName);

		// 53 A: a French mail takes the custom fr/ template first
		const customTemplatePaths = mailLanguage === 'fr'
			? [
					path.join(customTemplatesDirectory, 'fr', templateFileName),
					customTemplatePath,
				]
			: [customTemplatePath];

		const templatePaths = mailLanguage === 'fr'
			? [
					...customTemplatePaths,
					path.join(systemTemplatesDirectory, 'fr', templateFileName),
					path.join(systemTemplatesDirectory, templateFileName),
				]
			: [
					...customTemplatePaths,
					path.join(systemTemplatesDirectory, templateFileName),
				];

		let templatePath: string | undefined;

		for (const candidatePath of templatePaths) {
			if (await fse.pathExists(candidatePath)) {
				templatePath = candidatePath;
				break;
			}
		}

		if (templatePath === undefined) {
			throw new InvalidPayloadError({ reason: `Template "${template}" doesn't exist` });
		}

		const templateString = await fse.readFile(templatePath, 'utf8');

		// A custom template outside fr/ keeps its own text, whatever the language
		const templateEngine = mailLanguage === 'fr'
			&& templatePath !== customTemplatePath
			? frenchLiquidEngine
			: liquidEngine;

		const renderContext = new Context(variables, templateEngine.options);

		const html: string = await templateEngine.parseAndRender(
			templateString,
			renderContext,
		);

		// 435 A: a custom base lays mails out, it never sets their subject
		if (template === 'base' || !customTemplatePaths.includes(templatePath)) {
			return { html, subject: undefined };
		}

		// 57 A: `{% capture subject %}` lands in the context's bottom scope; a
		// `{% render %}` partial gets a scope of its own, so its capture is lost
		const bottomScope = renderContext.bottom() as Record<string, unknown>;

		if (!Object.hasOwn(bottomScope, 'subject')) {
			return { html, subject: undefined };
		}

		const capturedSubject = bottomScope['subject'];

		// 436 A: `{% assign subject = nil %}`, an undefined variable or an object
		// is no subject text
		if (typeof capturedSubject !== 'string') {
			throw new InvalidPayloadError({
				reason: `Template ${JSON.stringify(templatePath)} sets a subject`
					+ ' that is not text',
			});
		}

		const templateSubject = capturedSubject
			.replace(/\s+/g, ' ')
			.trim();

		if (templateSubject === '') {
			throw new InvalidPayloadError({
				reason: `Template ${JSON.stringify(templatePath)} sets an empty subject`,
			});
		}

		return { html, subject: templateSubject };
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
