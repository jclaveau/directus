import { ItemsService } from "./items.js";
import { InvalidPayloadError } from "@directus/errors";

//#region src/services/revisions.ts
var RevisionsService = class extends ItemsService {
	constructor(options) {
		super("directus_revisions", options);
	}
	async revert(pk) {
		const revision = await super.readOne(pk);
		if (revision["collection"] === "directus_user_identities") throw new InvalidPayloadError({ reason: `An identity revision can't be reverted` });
		if (revision["collection"] === "directus_user_emails") throw new InvalidPayloadError({ reason: `An address revision can't be reverted` });
		if (!revision["data"]) throw new InvalidPayloadError({ reason: `Revision doesn't contain data to revert to` });
		if (revision["collection"] === "directus_users") throw new InvalidPayloadError({ reason: `A user revision can't be reverted` });
		await new ItemsService(revision["collection"], {
			accountability: this.accountability,
			knex: this.knex,
			schema: this.schema
		}).updateOne(revision["item"], revision["data"]);
	}
	setDefaultOptions(opts) {
		if (!opts) return {
			autoPurgeCache: false,
			bypassLimits: true
		};
		if (!("autoPurgeCache" in opts)) opts.autoPurgeCache = false;
		if (!("bypassLimits" in opts)) opts.bypassLimits = true;
		return opts;
	}
	async createMany(data, opts) {
		return super.createMany(data, this.setDefaultOptions(opts));
	}
	async updateGroups(groups, opts) {
		return super.updateGroups(groups, this.setDefaultOptions(opts));
	}
};

//#endregion
export { RevisionsService };