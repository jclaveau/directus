import { InvalidQueryError } from '@directus/errors';
import {
	InvalidDateAdjustmentError,
	parseFilter,
	parsePreset,
} from '@directus/utils';

/**
 * A stored filter (permission, field validation, flow condition) holding a
 * $NOW adjustment it cannot read is refused as a 400, as the same $NOW in a
 * request filter is in sanitizeQuery.
 */
function refuseUnreadableDateAdjustment<Parsed>(
	parseStored: () => Parsed,
): Parsed {
	try {
		return parseStored();
	}
	catch (parseError) {
		if (parseError instanceof InvalidDateAdjustmentError) {
			throw new InvalidQueryError({ reason: parseError.message });
		}

		throw parseError;
	}
}

export function parseStoredFilter(
	...parseArguments: Parameters<typeof parseFilter>
) {
	return refuseUnreadableDateAdjustment(() => parseFilter(...parseArguments));
}

export function parseStoredPreset(
	...parseArguments: Parameters<typeof parsePreset>
) {
	return refuseUnreadableDateAdjustment(() => parsePreset(...parseArguments));
}
