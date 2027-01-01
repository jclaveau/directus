import { InvalidPayloadError, InvalidQueryError } from '@directus/errors';
import {
	InvalidDateAdjustmentError,
	parseFilter,
	parseNowVariable,
	parsePreset,
} from '@directus/utils';
import type { Filter } from '@directus/types';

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

/** A query's `$NOW` as a date, a `$NOW` adjustment it cannot read as a 400. */
export function parseQueryNowVariable(nowVariable: string): Date {
	return refuseUnreadableDateAdjustment(() => parseNowVariable(nowVariable));
}

export function parseStoredPreset(
	...parseArguments: Parameters<typeof parsePreset>
) {
	return refuseUnreadableDateAdjustment(() => parsePreset(...parseArguments));
}

/**
 * Refuses saving a filter or preset holding a $NOW adjustment no read could
 * parse. Any other parse error is left to the read, as before this check.
 */
function refuseUnsavableDateAdjustment(parseSaved: () => unknown) {
	try {
		parseSaved();
	}
	catch (parseError) {
		if (parseError instanceof InvalidDateAdjustmentError) {
			throw new InvalidPayloadError({ reason: parseError.message });
		}
	}
}

export function refuseUnsavableFilter(savedFilter: unknown) {
	if (savedFilter === null || typeof savedFilter !== 'object') {
		return;
	}

	refuseUnsavableDateAdjustment(() => {
		return parseFilter(savedFilter as Filter, null);
	});
}

export function refuseUnsavablePreset(savedPreset: unknown) {
	if (savedPreset === null || typeof savedPreset !== 'object') {
		return;
	}

	refuseUnsavableDateAdjustment(() => {
		return parsePreset(savedPreset as Record<string, unknown>, null, {});
	});
}

export function refuseUnsavableFieldMeta(
	fieldMeta: { validation?: unknown; conditions?: unknown } | null | undefined,
) {
	refuseUnsavableFilter(fieldMeta?.validation);

	if (!Array.isArray(fieldMeta?.conditions)) {
		return;
	}

	for (const fieldCondition of fieldMeta.conditions) {
		refuseUnsavableFilter(fieldCondition?.rule);
	}
}
