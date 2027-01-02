import { applyFunctionToColumnName } from "./apply-function-to-column-name.js";
import { getFunctions } from "../../helpers/index.js";
import { InvalidQueryError } from "@directus/errors";
import { getFunctionsForType } from "@directus/utils/values";
import { matchBetweenParens } from "@directus/utils";

//#region src/database/run-ast/utils/get-column.ts
/**
* Return column prefixed by table. If column includes functions (like `year(date_created)`), the
* column is replaced with the appropriate SQL
*
* @param knex Current knex / transaction instance
* @param table Collection or alias in which column resides
* @param column name of the column
* @param alias Whether or not to add a SQL AS statement
* @param schema For retrieval of the column type
* @param options The statement's alias generator, and optional parameters
* @returns Knex raw instance
*/
function getColumn(knex, table, column, alias = applyFunctionToColumnName(column), schema, options) {
	const fn = getFunctions(knex, schema);
	if (column.includes("(") && column.includes(")")) {
		const functionName = column.split("(")[0];
		const columnName = matchBetweenParens(column)?.[1];
		if (columnName === void 0) throw new InvalidQueryError({ reason: `Function ${JSON.stringify(column)} names no field` });
		if (functionName in fn) {
			const collectionName = options.originalCollectionName || table;
			const type = schema?.collections[collectionName]?.fields?.[columnName]?.type ?? "unknown";
			if (getFunctionsForType(type).includes(functionName) === false) throw new InvalidQueryError({ reason: `Invalid function specified "${functionName}"` });
			const result = fn[functionName](table, columnName, {
				type,
				relationalCountOptions: isFunctionColumnOptions(options) ? {
					query: options.query,
					cases: options.cases,
					permissions: options.permissions
				} : void 0,
				originalCollectionName: options.originalCollectionName,
				generateAlias: options.generateAlias
			});
			if (alias) return knex.raw(result + " AS ??", [alias]);
			return result;
		} else throw new InvalidQueryError({ reason: `Invalid function specified "${functionName}"` });
	}
	if (alias && column !== alias) return knex.ref(`${table}.${column}`).as(alias);
	return knex.ref(`${table}.${column}`);
}
function isFunctionColumnOptions(options) {
	return !!options && "query" in options;
}

//#endregion
export { getColumn };