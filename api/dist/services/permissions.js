import { uniq } from "../utils/lodash-es-used.js";
import { withMeta, withoutMeta } from "../utils/read-meta.js";
import { withAppMinimalPermissions } from "../permissions/lib/with-app-minimal-permissions.js";
import { fetchPolicies } from "../permissions/lib/fetch-policies.js";
import { refuseUnsavableFilter, refuseUnsavablePreset } from "../utils/parse-filter.js";
import { fetchPermissions } from "../permissions/lib/fetch-permissions.js";
import { validateAccess } from "../permissions/modules/validate-access/validate-access.js";
import { clearCachesAfterCommit } from "../utils/clear-caches-after-commit.js";
import { ItemsService } from "./items.js";
import { ForbiddenError } from "@directus/errors";

//#region src/services/permissions.ts
var PermissionsService = class extends ItemsService {
	constructor(options) {
		super("directus_permissions", options);
	}
	async clearCaches(opts) {
		await clearCachesAfterCommit(this.knex, this.cache, opts);
	}
	async readByQuery(query, opts) {
		const result = await super.readByQuery(query, opts);
		return withMeta(withAppMinimalPermissions(this.accountability, withoutMeta(result), query.filter), result.getMeta());
	}
	async createMany(data, opts) {
		refuseUnsavablePermissions(data);
		const res = await super.createMany(data, opts);
		await this.clearCaches(opts);
		return res;
	}
	async updateGroups(groups, opts) {
		refuseUnsavablePermissions(groups.map((group) => {
			return group.data;
		}));
		const res = await super.updateGroups(groups, opts);
		await this.clearCaches(opts);
		return res;
	}
	async upsertMany(payloads, opts) {
		refuseUnsavablePermissions(payloads);
		const res = await super.upsertMany(payloads, opts);
		await this.clearCaches(opts);
		return res;
	}
	async deleteMany(keys, opts) {
		const res = await super.deleteMany(keys, opts);
		await this.clearCaches(opts);
		return res;
	}
	async getItemPermissions(collection, primaryKey) {
		if (!this.accountability?.user) throw new ForbiddenError({ reason: "You must be authenticated to read item permissions." });
		if (this.accountability?.admin) return {
			update: { access: true },
			delete: { access: true },
			share: { access: true }
		};
		const itemPermissions = {
			update: { access: false },
			delete: { access: false },
			share: { access: false }
		};
		let updateAction = "update";
		const schema = this.schema.collections[collection];
		if (schema?.singleton) {
			const itemsService = new ItemsService(collection, {
				knex: this.knex,
				schema: this.schema
			});
			const query = {
				fields: [schema.primary],
				limit: 1
			};
			try {
				if (!(await itemsService.readByQuery(query))[0]) updateAction = "create";
			} catch {
				updateAction = "create";
			}
		}
		await Promise.all(Object.keys(itemPermissions).map((key) => {
			const action = key;
			const checkAction = action === "update" ? updateAction : action;
			if (!this.accountability) {
				itemPermissions[action].access = true;
				return Promise.resolve();
			}
			const opts = {
				accountability: this.accountability,
				action: checkAction,
				collection
			};
			if (primaryKey) opts.primaryKeys = [primaryKey];
			return validateAccess(opts, {
				schema: this.schema,
				knex: this.knex
			}).then(() => itemPermissions[action].access = true).catch(() => {});
		}));
		if (schema?.singleton && itemPermissions.update.access) {
			const context = {
				schema: this.schema,
				knex: this.knex
			};
			const permissions = await fetchPermissions({
				policies: await fetchPolicies(this.accountability, context),
				accountability: this.accountability,
				action: updateAction,
				collections: [collection]
			}, context);
			let fields = [];
			let presets = {};
			for (const permission of permissions) {
				if (permission.fields && fields[0] !== "*") {
					fields = uniq([...fields, ...permission.fields]);
					if (fields.includes("*")) fields = ["*"];
				}
				if (permission.presets) presets = {
					...presets ?? {},
					...permission.presets
				};
			}
			itemPermissions.update.fields = fields;
			itemPermissions.update.presets = presets;
		}
		return itemPermissions;
	}
};
function refuseUnsavablePermissions(permissionPayloads) {
	for (const permissionPayload of permissionPayloads) {
		refuseUnsavableFilter(permissionPayload["permissions"]);
		refuseUnsavableFilter(permissionPayload["validation"]);
		refuseUnsavablePreset(permissionPayload["presets"]);
	}
}

//#endregion
export { PermissionsService };