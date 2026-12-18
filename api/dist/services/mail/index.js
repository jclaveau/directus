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
import { Liquid } from "liquidjs";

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
		path.resolve(env["EMAIL_TEMPLATES_PATH"]),
		path.resolve(__dirname, "templates", "fr"),
		path.resolve(__dirname, "templates")
	],
	extname: ".liquid"
});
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
			html = await this.renderTemplate(template.name, templateData, template.language ?? "en");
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
		const customTemplatePath = path.resolve(env["EMAIL_TEMPLATES_PATH"], `${template}.liquid`);
		const systemTemplatePath = mailLanguage === "fr" ? path.join(__dirname, "templates", "fr", `${template}.liquid`) : path.join(__dirname, "templates", `${template}.liquid`);
		const isCustomTemplate = await fse.pathExists(customTemplatePath);
		const templatePath = isCustomTemplate ? customTemplatePath : systemTemplatePath;
		if (await fse.pathExists(templatePath) === false) throw new InvalidPayloadError({ reason: `Template "${template}" doesn't exist` });
		const templateString = await fse.readFile(templatePath, "utf8");
		return await (mailLanguage === "fr" && !isCustomTemplate ? frenchLiquidEngine : liquidEngine).parseAndRender(templateString, variables);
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