import { InvalidPayloadError, InvalidQueryError } from '@directus/errors';
import {
	InvalidDateAdjustmentError,
	parseFilter,
	parseFilterDynamicVariables,
	parsePreset,
} from '@directus/utils';
import type { Accountability, Filter } from '@directus/types';

/**
 * A filter (stored, or a service call's) holding a $NOW adjustment it cannot
 * read is refused as a 400, as the same $NOW in a request filter is in
 * sanitizeQuery.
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

// The filter nodes whose dynamic variables are resolved: their values are
// data now, a `$NOW` among them is text to compare, not a date to resolve.
const parsedFilterNodes = new WeakSet<object>();

/** Marks the filter and each node in it as resolved, answers the filter. */
export function markParsedFilter<MarkedFilter>(
	filterNode: MarkedFilter,
): MarkedFilter {
	if (
		filterNode === null
		|| typeof filterNode !== 'object'
		|| filterNode instanceof Date
	) {
		return filterNode;
	}

	parsedFilterNodes.add(filterNode);

	for (const childNode of Object.values(filterNode)) {
		markParsedFilter(childNode);
	}

	return filterNode;
}

export function isParsedFilter(filterNode: unknown): boolean {
	return typeof filterNode === 'object'
		&& filterNode !== null
		&& parsedFilterNodes.has(filterNode);
}

/**
 * A service call's filter with its dynamic variables resolved as REST resolves
 * them, each node marked resolved: a second pass leaves it as it is.
 */
export function parseServiceFilter(
	serviceFilter: Filter,
	accountability: Accountability | null,
	filterContext: Parameters<typeof parseFilterDynamicVariables>[2],
): Filter {
	return markParsedFilter(refuseUnreadableDateAdjustment(() => {
		return parseFilterDynamicVariables(
			serviceFilter,
			accountability,
			filterContext,
			parsedFilterNodes,
		);
	}));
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
