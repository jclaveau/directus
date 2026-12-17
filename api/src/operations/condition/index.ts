import { defineOperationApi } from '@directus/extensions';
import type { Filter } from '@directus/types';
import { validatePayload } from '@directus/utils';
import { parseStoredFilter } from '../../utils/parse-filter.js';
import { FailedValidationError, joiValidationErrorItemToErrorExtensions } from '@directus/validation';

type Options = {
	filter: Filter;
};

export default defineOperationApi<Options>({
	id: 'condition',

	handler: ({ filter }, { data, accountability }) => { // bb-out-of-scope: #651 flows
		const parsedFilter = parseStoredFilter(filter, accountability, undefined, true);

		if (!parsedFilter) {
			return null;
		}

		const errors = validatePayload(parsedFilter, data, { requireAll: true });

		if (errors.length > 0) {
			const validationErrors = errors
				.map((error) =>
					error.details.map((details) => new FailedValidationError(joiValidationErrorItemToErrorExtensions(details))),
				)
				.flat();

			throw validationErrors;
		} else {
			return null;
		}
	},
});
