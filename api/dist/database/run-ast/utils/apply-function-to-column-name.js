import { InvalidQueryError } from "@directus/errors";
import { matchBetweenParens } from "@directus/utils";

//#region src/database/run-ast/utils/apply-function-to-column-name.ts
/**
* Takes in a column name, and transforms the original name with the generated column name based on
* the applied function.
*
* @example
*
* ```js
* applyFunctionToColumnName('year(date_created)');
* // => "date_created_year"
* ```
*/
function applyFunctionToColumnName(column) {
	if (column.includes("(") && column.includes(")")) {
		const functionName = column.split("(")[0];
		const columnName = matchBetweenParens(column)?.[1];
		if (columnName === void 0) throw new InvalidQueryError({ reason: `Function ${JSON.stringify(column)} names no field` });
		return `${columnName}_${functionName}`;
	} else return column;
}

//#endregion
export { applyFunctionToColumnName };