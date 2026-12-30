import { InvalidPayloadError, InvalidQueryError } from "@directus/errors";
import { InvalidDateAdjustmentError, parseFilter, parsePreset } from "@directus/utils";

//#region src/utils/parse-filter.ts
/**
* A stored filter (permission, field validation, flow condition) holding a
* $NOW adjustment it cannot read is refused as a 400, as the same $NOW in a
* request filter is in sanitizeQuery.
*/
function refuseUnreadableDateAdjustment(parseStored) {
	try {
		return parseStored();
	} catch (parseError) {
		if (parseError instanceof InvalidDateAdjustmentError) throw new InvalidQueryError({ reason: parseError.message });
		throw parseError;
	}
}
function parseStoredFilter(...parseArguments) {
	return refuseUnreadableDateAdjustment(() => parseFilter(...parseArguments));
}
function parseStoredPreset(...parseArguments) {
	return refuseUnreadableDateAdjustment(() => parsePreset(...parseArguments));
}
/**
* Refuses saving a filter or preset holding a $NOW adjustment no read could
* parse. Any other parse error is left to the read, as before this check.
*/
function refuseUnsavableDateAdjustment(parseSaved) {
	try {
		parseSaved();
	} catch (parseError) {
		if (parseError instanceof InvalidDateAdjustmentError) throw new InvalidPayloadError({ reason: parseError.message });
	}
}
function refuseUnsavableFilter(savedFilter) {
	if (savedFilter === null || typeof savedFilter !== "object") return;
	refuseUnsavableDateAdjustment(() => {
		return parseFilter(savedFilter, null);
	});
}
function refuseUnsavablePreset(savedPreset) {
	if (savedPreset === null || typeof savedPreset !== "object") return;
	refuseUnsavableDateAdjustment(() => {
		return parsePreset(savedPreset, null, {});
	});
}
function refuseUnsavableFieldMeta(fieldMeta) {
	refuseUnsavableFilter(fieldMeta?.validation);
	if (!Array.isArray(fieldMeta?.conditions)) return;
	for (const fieldCondition of fieldMeta.conditions) refuseUnsavableFilter(fieldCondition?.rule);
}

//#endregion
export { parseStoredFilter, parseStoredPreset, refuseUnsavableFieldMeta, refuseUnsavableFilter, refuseUnsavablePreset };