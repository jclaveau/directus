import { InvalidQueryError } from '@directus/errors';
import {
	InvalidDateAdjustmentError,
	parseFilter as parseStoredFilter,
	parsePreset as parseStoredPreset,
} from '@directus/utils';

/**
 * A stored filter (permission, field validation, flow condition) holding a
 * $NOW adjustment it cannot read is refused as a 400, as the same $NOW in a
 * request filter is in sanitizeQuery.
 */
function refuseDateAdjustment<Parsed>(parseStored: () => Parsed): Parsed {
	try {
		return parseStored();
	}
	catch (error) {
		if (error instanceof InvalidDateAdjustmentError) {
			throw new InvalidQueryError({ reason: error.message });
		}

		throw error;
	}
}

export function parseFilter(
	...parseArguments: Parameters<typeof parseStoredFilter>
) {
	return refuseDateAdjustment(() => parseStoredFilter(...parseArguments));
}

export function parsePreset(
	...parseArguments: Parameters<typeof parseStoredPreset>
) {
	return refuseDateAdjustment(() => parseStoredPreset(...parseArguments));
}
