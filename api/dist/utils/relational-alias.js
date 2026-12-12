import { extractError } from "../database/errors/dialects/postgres.js";
import { ErrorCode, InvalidPayloadError, isDirectusError } from "@directus/errors";
import { isObject, toArray } from "@directus/utils";

//#region src/utils/relational-alias.ts
const RELATIONAL_ALIAS_SPECIALS = [
	"o2m",
	"m2m",
	"m2a",
	"translations",
	"files"
];
/**
* The relational special a `directus_fields` row carries, as the CSV text the
* table stores or as the array the API takes.
*/
function findRelationalSpecial(fieldSpecial) {
	if (fieldSpecial === null || fieldSpecial === void 0) return;
	const fieldSpecials = toArray(fieldSpecial);
	return RELATIONAL_ALIAS_SPECIALS.find((relationalSpecial) => {
		return fieldSpecials.includes(relationalSpecial);
	});
}
function unnamedRelationalAliasReason(collection, field, relationalSpecial) {
	const specialArticle = ["translations", "files"].includes(relationalSpecial) ? "a" : "an";
	return `Field ${JSON.stringify(field)} of ${JSON.stringify(collection)} is ${specialArticle} ${relationalSpecial} alias no relation names in one_field`;
}
/**
* The generated column of `directus_fields` the relational alias foreign key
* holds. It is the database's, not a field: no read hands it out.
*/
const RELATION_ALIAS_COLUMN = "relation_alias";
function isRelationAliasColumn(tableName, columnName) {
	return tableName === "directus_fields" && columnName === RELATION_ALIAS_COLUMN;
}
const RELATION_ALIAS_KEY = `collection, ${RELATION_ALIAS_COLUMN}`;
/**
* The error a commit the relational alias foreign key refused is answered
* with; any other error is handed back unchanged.
*/
function unnamedAliasCommitError(commitError) {
	const commitDetail = isObject(commitError) ? commitError["detail"] : void 0;
	if (typeof commitDetail !== "string") return commitError;
	const translatedError = extractError(commitError, {});
	if (!isDirectusError(translatedError, ErrorCode.InvalidForeignKey) || translatedError.extensions.field !== RELATION_ALIAS_KEY) return commitError;
	const aliasMatch = commitDetail.match(/^Key \(collection, relation_alias\)=\(([^,()]+), ([^,()]+)\)/);
	if (aliasMatch === null) return new InvalidPayloadError({ reason: `The relational alias foreign key refused the commit with the detail ${JSON.stringify(commitDetail)}` });
	const [, aliasCollection, aliasField] = aliasMatch;
	return new InvalidPayloadError({ reason: `Field ${JSON.stringify(aliasField)} of ${JSON.stringify(aliasCollection)} is a relational alias no relation names in one_field` });
}

//#endregion
export { RELATIONAL_ALIAS_SPECIALS, RELATION_ALIAS_COLUMN, findRelationalSpecial, isRelationAliasColumn, unnamedAliasCommitError, unnamedRelationalAliasReason };