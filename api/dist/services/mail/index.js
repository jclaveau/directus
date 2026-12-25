import { useLogger } from "../../logger/index.js";
import { Url } from "../../utils/url.js";
import database_default from "../../database/index.js";
import emitter_default from "../../emitter.js";
import getMailer from "../../mailer.js";
import { useEnv } from "@directus/env";
import { InvalidPayloadError } from "@directus/errors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isObject } from "@directus/utils";
import fse from "fs-extra";
import { AssignTag, BlockTag, CaptureTag, Context, IncludeTag, LayoutTag, Liquid } from "liquidjs";

//#region src/services/mail/index.ts
const env = useEnv();
const logger = useLogger();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCALABUS_LOGO_SRC = "cid:scalabus-logo";
const SCALABUS_LOGO_ATTACHMENT = {
	filename: "scalabus-logo.png",
	path: path.resolve(__dirname, "img", "scalabus-logo.png"),
	cid: "scalabus-logo"
};
const liquidEngine = new Liquid({
	root: [path.resolve(env["EMAIL_TEMPLATES_PATH"]), path.resolve(__dirname, "templates")],
	extname: ".liquid"
});
const frenchLiquidEngine = new Liquid({
	root: [
		path.resolve(env["EMAIL_TEMPLATES_PATH"], "fr"),
		path.resolve(env["EMAIL_TEMPLATES_PATH"]),
		path.resolve(__dirname, "templates", "fr"),
		path.resolve(__dirname, "templates")
	],
	extname: ".liquid"
});
const customBasePaths = [path.resolve(env["EMAIL_TEMPLATES_PATH"], "base.liquid"), path.resolve(env["EMAIL_TEMPLATES_PATH"], "fr", "base.liquid")];
const childBlockSubjects = /* @__PURE__ */ new WeakMap();
const subjectWriteCounts = /* @__PURE__ */ new WeakMap();
function countSubjectWrite(renderContext) {
	subjectWriteCounts.set(renderContext, (subjectWriteCounts.get(renderContext) ?? 0) + 1);
}
function* keepSubjectOutOfCustomBase(templateFile, renderContext, tagRender) {
	if (templateFile === void 0 || !customBasePaths.includes(templateFile)) return yield* tagRender;
	const bottomScope = renderContext.bottom();
	const hadSubject = Object.hasOwn(bottomScope, "subject");
	const subjectBefore = bottomScope["subject"];
	const childBlockSubjectBefore = childBlockSubjects.get(renderContext);
	const tagOutput = yield* tagRender;
	const childBlockSubjectAfter = childBlockSubjects.get(renderContext);
	if (childBlockSubjectAfter !== childBlockSubjectBefore && childBlockSubjectAfter !== void 0) bottomScope["subject"] = childBlockSubjectAfter.subject;
	else if (hadSubject) bottomScope["subject"] = subjectBefore;
	else delete bottomScope["subject"];
	return tagOutput;
}
function* recordChildBlockSubject(renderContext, blockRender) {
	const bottomScope = renderContext.bottom();
	const subjectWritesBefore = subjectWriteCounts.get(renderContext);
	const blockOutput = yield* blockRender;
	if (Object.hasOwn(bottomScope, "subject") && subjectWriteCounts.get(renderContext) !== subjectWritesBefore) childBlockSubjects.set(renderContext, { subject: bottomScope["subject"] });
	return blockOutput;
}
var CustomBaseSubjectRestoringAssignTag = class extends AssignTag {
	*render(renderContext) {
		yield* keepSubjectOutOfCustomBase(this.token.file, renderContext, super.render(renderContext));
		if (Reflect.get(this, "key") === "subject") countSubjectWrite(renderContext);
	}
};
var CustomBaseSubjectRestoringCaptureTag = class extends CaptureTag {
	*render(renderContext) {
		yield* keepSubjectOutOfCustomBase(this.variable === "subject" ? this.token.file : void 0, renderContext, super.render(renderContext));
		if (this.variable === "subject") countSubjectWrite(renderContext);
	}
};
var CustomBaseSubjectRestoringIncludeTag = class extends IncludeTag {
	*render(renderContext, tagEmitter) {
		return yield* keepSubjectOutOfCustomBase(this.token.file, renderContext, super.render(renderContext, tagEmitter));
	}
};
var CustomBaseSubjectRestoringLayoutTag = class extends LayoutTag {
	*render(renderContext, tagEmitter) {
		return yield* keepSubjectOutOfCustomBase(this.token.file, renderContext, super.render(renderContext, tagEmitter));
	}
};
function uncountSuperBlockWrites(renderContext, superBlock) {
	const superBlockDrop = superBlock;
	const superBlockRender = superBlockDrop?.superBlockRender;
	if (superBlockDrop === void 0 || superBlockRender === void 0) return;
	superBlockDrop.superBlockRender = function* (blockEmitter) {
		const subjectWritesBefore = subjectWriteCounts.get(renderContext);
		const superBlockOutput = yield superBlockRender(blockEmitter);
		if (subjectWritesBefore === void 0) subjectWriteCounts.delete(renderContext);
		else subjectWriteCounts.set(renderContext, subjectWritesBefore);
		return superBlockOutput;
	};
}
var ChildSubjectRecordingBlockTag = class extends BlockTag {
	*render(renderContext, tagEmitter) {
		if (this.token.file !== void 0) return yield* super.render(renderContext, tagEmitter);
		const storedBlocks = renderContext.getRegister("blocks", {});
		const storedBlockRenderBefore = storedBlocks[this.block];
		yield* recordChildBlockSubject(renderContext, super.render(renderContext, tagEmitter));
		const storedBlockRender = storedBlocks[this.block];
		if (storedBlockRender !== void 0 && storedBlockRender !== storedBlockRenderBefore) storedBlocks[this.block] = function* (superBlock, blockEmitter) {
			uncountSuperBlockWrites(renderContext, superBlock);
			return yield* recordChildBlockSubject(renderContext, storedBlockRender(superBlock, blockEmitter));
		};
	}
};
for (const templateEngine of [liquidEngine, frenchLiquidEngine]) {
	templateEngine.registerTag("assign", CustomBaseSubjectRestoringAssignTag);
	templateEngine.registerTag("capture", CustomBaseSubjectRestoringCaptureTag);
	templateEngine.registerTag("include", CustomBaseSubjectRestoringIncludeTag);
	templateEngine.registerTag("layout", CustomBaseSubjectRestoringLayoutTag);
	templateEngine.registerTag("block", ChildSubjectRecordingBlockTag);
}
var MailService = class {
	schema;
	accountability;
	knex;
	mailer;
	constructor(opts) {
		this.schema = opts.schema;
		this.accountability = opts.accountability || null;
		this.knex = opts?.knex || database_default();
		this.mailer = getMailer();
		if (env["EMAIL_VERIFY_SETUP"]) this.mailer.verify((error) => {
			if (error) {
				logger.warn(`Email connection failed:`);
				logger.warn(error);
			}
		});
	}
	async send(options) {
		const payload = await emitter_default.emitFilter(`email.send`, options, {});
		if (!payload) return null;
		const { template,...emailOptions } = payload;
		let { html } = options;
		let { attachments } = emailOptions;
		const defaultTemplateData = await this.getDefaultTemplateData();
		if (isObject(emailOptions.from) && (!emailOptions.from.name || !emailOptions.from.address)) throw new InvalidPayloadError({ reason: "A name and address property are required in the \"from\" object" });
		const from = isObject(emailOptions.from) ? emailOptions.from : {
			name: defaultTemplateData.projectName,
			address: emailOptions.from || env["EMAIL_FROM"]
		};
		if (template) {
			let templateData = template.data;
			templateData = {
				...defaultTemplateData,
				...templateData
			};
			const renderedTemplate = await this.renderTemplate(template.name, templateData, template.language ?? "en");
			html = renderedTemplate.html;
			const templateSubject = renderedTemplate.subject ?? template.codedSubject;
			if (!(typeof emailOptions.subject === "string" && emailOptions.subject.trim() !== "") && templateSubject !== void 0) emailOptions.subject = templateSubject;
			if (templateData["projectLogo"] === SCALABUS_LOGO_SRC) attachments = [...attachments ?? [], SCALABUS_LOGO_ATTACHMENT];
		}
		if (typeof html === "string") html = html.split("\n").map((line) => line.trim()).join("\n");
		const attachmentOptions = attachments === void 0 ? {} : { attachments };
		return await this.mailer.sendMail({
			...emailOptions,
			from,
			html,
			...attachmentOptions
		});
	}
	async renderTemplate(template, variables, mailLanguage) {
		const customTemplatesDirectory = path.resolve(env["EMAIL_TEMPLATES_PATH"]);
		const systemTemplatesDirectory = path.join(__dirname, "templates");
		const templateFileName = `${template}.liquid`;
		const customTemplatePath = path.join(customTemplatesDirectory, templateFileName);
		const customTemplatePaths = mailLanguage === "fr" ? [path.join(customTemplatesDirectory, "fr", templateFileName), customTemplatePath] : [customTemplatePath];
		const templatePaths = mailLanguage === "fr" ? [
			...customTemplatePaths,
			path.join(systemTemplatesDirectory, "fr", templateFileName),
			path.join(systemTemplatesDirectory, templateFileName)
		] : [...customTemplatePaths, path.join(systemTemplatesDirectory, templateFileName)];
		let templatePath;
		for (const candidatePath of templatePaths) if (await fse.pathExists(candidatePath)) {
			templatePath = candidatePath;
			break;
		}
		if (templatePath === void 0) throw new InvalidPayloadError({ reason: `Template "${template}" doesn't exist` });
		const templateString = await fse.readFile(templatePath, "utf8");
		const templateEngine = mailLanguage === "fr" && templatePath !== customTemplatePath ? frenchLiquidEngine : liquidEngine;
		const renderContext = new Context(variables, templateEngine.options);
		const html = await templateEngine.parseAndRender(templateString, renderContext);
		if (template === "base" || !customTemplatePaths.includes(templatePath)) return {
			html,
			subject: void 0
		};
		const bottomScope = renderContext.bottom();
		if (!Object.hasOwn(bottomScope, "subject")) return {
			html,
			subject: void 0
		};
		const capturedSubject = bottomScope["subject"];
		if (typeof capturedSubject !== "string") throw new InvalidPayloadError({ reason: `Template ${JSON.stringify(templatePath)} sets a subject that is not text` });
		const templateSubject = capturedSubject.replace(/\s+/g, " ").trim();
		if (templateSubject === "") throw new InvalidPayloadError({ reason: `Template ${JSON.stringify(templatePath)} sets an empty subject` });
		return {
			html,
			subject: templateSubject
		};
	}
	async getDefaultTemplateData() {
		const projectInfo = await this.knex.select([
			"project_name",
			"project_logo",
			"project_color",
			"project_url"
		]).from("directus_settings").first();
		return {
			projectName: projectInfo?.project_name || "Scalabus",
			projectColor: projectInfo?.project_color || "#171717",
			projectLogo: getProjectLogoURL(projectInfo?.project_logo),
			projectUrl: projectInfo?.project_url || ""
		};
		function getProjectLogoURL(logoID) {
			if (!logoID) return SCALABUS_LOGO_SRC;
			return new Url(env["PUBLIC_URL"]).addPath("assets", logoID).toString();
		}
	}
};

//#endregion
export { MailService };