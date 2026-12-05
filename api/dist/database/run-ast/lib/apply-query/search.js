import { IDENTITIES_ALIAS_FIELD, identityEmailSearchFilter } from "../../../../utils/identity-email-search.js";
import { getCases } from "../../../../permissions/modules/process-ast/lib/get-cases.js";
import { isValidUuid } from "../../../../utils/is-valid-uuid.js";
import { parseNumericString } from "../../../../utils/parse-numeric-string.js";
import { applyFilter } from "./filter/index.js";
import { getHelpers } from "../../../helpers/index.js";
import { isIn } from "@directus/utils/values";
import { NUMERIC_TYPES } from "@directus/constants";

//#region src/database/run-ast/lib/apply-query/search.ts
function applySearch(knex, schema, dbQuery, searchQuery, collection, aliasMap, permissions, generateAlias) {
	const { number: numberHelper } = getHelpers(knex);
	const allowedFields = new Set(permissions.filter((p) => p.collection === collection).flatMap((p) => p.fields ?? []));
	let fields = Object.entries(schema.collections[collection].fields);
	const { cases, caseMap } = getCases(collection, permissions, []);
	if (cases.length !== 0 && !allowedFields.has("*")) fields = fields.filter((field) => allowedFields.has(field[0]));
	dbQuery.andWhere(function(queryBuilder) {
		let needsFallbackCondition = true;
		fields.forEach(([name, field]) => {
			const whenCases = allowedFields.has("*") ? [] : (caseMap[name] ?? []).map((caseIndex) => cases[caseIndex]);
			const fieldType = getFieldType(field);
			if (fieldType !== null) needsFallbackCondition = false;
			else return;
			if (cases.length !== 0 && whenCases?.length !== 0) queryBuilder.orWhere((subQuery) => {
				addSearchCondition(subQuery, name, fieldType, "and");
				applyFilter(knex, schema, subQuery, { _or: whenCases }, collection, aliasMap, cases, permissions, generateAlias);
			});
			else addSearchCondition(queryBuilder, name, fieldType, "or");
		});
		const identityEmailFilter = identityEmailSearchFilter(collection, searchQuery, permissions);
		const identitiesReadable = cases.length === 0 || allowedFields.has("*") || allowedFields.has(IDENTITIES_ALIAS_FIELD);
		if (identityEmailFilter !== null && identitiesReadable) {
			needsFallbackCondition = false;
			const identitiesCases = cases.length === 0 || allowedFields.has("*") ? [] : (caseMap[IDENTITIES_ALIAS_FIELD] ?? []).map((caseIndex) => cases[caseIndex]);
			queryBuilder.orWhere((subQuery) => {
				applyFilter(knex, schema, subQuery, identitiesCases.length === 0 ? identityEmailFilter : { _and: [identityEmailFilter, { _or: identitiesCases }] }, collection, aliasMap, cases, permissions, generateAlias);
			});
		}
		if (needsFallbackCondition) queryBuilder.orWhereRaw("1 = 0");
	});
	function addSearchCondition(queryBuilder, name, fieldType, logical) {
		if (fieldType === null) return;
		if (fieldType === "string") queryBuilder[logical].whereRaw(`LOWER(??) LIKE ?`, [`${collection}.${name}`, `%${searchQuery.toLowerCase()}%`]);
		else if (fieldType === "numeric") numberHelper.addSearchCondition(queryBuilder, collection, name, parseNumericString(searchQuery), logical);
		else if (fieldType === "uuid") queryBuilder[logical].where({ [`${collection}.${name}`]: searchQuery });
	}
	function getFieldType(field) {
		if (["text", "string"].includes(field.type)) return "string";
		if (isNumericField(field)) {
			const number = parseNumericString(searchQuery);
			if (number === null) return null;
			if (numberHelper.isNumberValid(number, field)) return "numeric";
		}
		if (field.type === "uuid" && isValidUuid(searchQuery)) return "uuid";
		return null;
	}
}
function isNumericField(field) {
	return isIn(field.type, NUMERIC_TYPES);
}

//#endregion
export { applySearch };