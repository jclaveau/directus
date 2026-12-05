import { getMilliseconds } from "../../utils/get-milliseconds.js";
import { cacheEnabled } from "../../cache-settings.js";
import { resolvedCacheTtl } from "../../cache-config.js";
import { getCache, getCacheValue, setCacheValue } from "../../cache.js";
import { getSimpleHash } from "@directus/utils";

//#region src/permissions/utils/fetch-dynamic-variable-data.ts
async function fetchDynamicVariableData(options, context) {
	const { UsersService } = await import("../../services/users.js");
	const { RolesService } = await import("../../services/roles.js");
	const { PoliciesService } = await import("../../services/policies.js");
	const contextData = {};
	if (options.accountability.user && (options.dynamicVariableContext.$CURRENT_USER?.size ?? 0) > 0) contextData["$CURRENT_USER"] = await fetchContextData("$CURRENT_USER", options.dynamicVariableContext, { user: options.accountability.user }, async (fields) => {
		return withVerifiedEmail(await new UsersService(context).readOne(options.accountability.user, { fields: toUserReadFields(fields) }), fields);
	});
	if (options.accountability.role && (options.dynamicVariableContext.$CURRENT_ROLE?.size ?? 0) > 0) contextData["$CURRENT_ROLE"] = await fetchContextData("$CURRENT_ROLE", options.dynamicVariableContext, { role: options.accountability.role }, async (fields) => {
		return await new RolesService(context).readOne(options.accountability.role, { fields });
	});
	if (options.accountability.roles && options.accountability.roles.length > 0 && (options.dynamicVariableContext.$CURRENT_ROLES?.size ?? 0) > 0) contextData["$CURRENT_ROLES"] = await fetchContextData("$CURRENT_ROLES", options.dynamicVariableContext, { roles: options.accountability.roles }, async (fields) => {
		return await new RolesService(context).readMany(options.accountability.roles, { fields });
	});
	if (options.policies.length > 0) if ((options.dynamicVariableContext.$CURRENT_POLICIES?.size ?? 0) > 0) {
		options.dynamicVariableContext.$CURRENT_POLICIES.add("id");
		contextData["$CURRENT_POLICIES"] = await fetchContextData("$CURRENT_POLICIES", options.dynamicVariableContext, { policies: options.policies }, async (fields) => {
			return await new PoliciesService(context).readMany(options.policies, { fields });
		});
	} else contextData["$CURRENT_POLICIES"] = options.policies.map((id) => ({ id }));
	return contextData;
}
/**
* 94 A: `$CURRENT_USER.identities.verified_email` is no column. It is the
* identity's email while the identity is verified, else null, so an `_in`
* filter on it matches only the addresses the user proved.
*/
const VERIFIED_EMAIL_FIELD = "identities.verified_email";
function toUserReadFields(fields) {
	if (!fields.includes(VERIFIED_EMAIL_FIELD)) return fields;
	const readFields = fields.filter((field) => field !== VERIFIED_EMAIL_FIELD);
	return [...new Set([
		...readFields,
		"identities.email",
		"identities.verified"
	])];
}
function withVerifiedEmail(userRow, fields) {
	const identityRows = userRow["identities"];
	if (!fields.includes(VERIFIED_EMAIL_FIELD) || !Array.isArray(identityRows)) return userRow;
	for (const identityRow of identityRows) identityRow.verified_email = identityRow.verified ? identityRow.email ?? null : null;
	return userRow;
}
async function fetchContextData(key, permissionContext, cacheContext, fetch) {
	const cache = cacheEnabled() ? getCache().cache : null;
	const fields = Array.from(permissionContext[key]);
	const cacheKey = cache ? `filter-context-${key.slice(1)}-${getSimpleHash(JSON.stringify({
		...cacheContext,
		fields
	}))}` : "";
	let data = void 0;
	if (cache) data = await getCacheValue(cache, cacheKey);
	if (!data) {
		data = await fetch(fields);
		if (cache) {
			const ttl = getMilliseconds(resolvedCacheTtl());
			await setCacheValue(cache, cacheKey, data, ttl);
		}
	}
	return data;
}

//#endregion
export { fetchDynamicVariableData };