import { isDirectusError } from '../../utils/is-directus-error.js';
import { isFetchResponse } from '../../utils/is-response.js';

/**
 * Whether a refresh error means Directus refused the session: a 4xx with a
 * Directus errors body, other than 408 and 429. A network error, a 5xx or a
 * proxy page says nothing about the session, which stays stored.
 */
export const isSessionRefusedError = (refreshError: unknown) => {
	if (typeof refreshError !== 'object' || refreshError === null) {
		return false;
	}

	if (!('response' in refreshError)) {
		return false;
	}

	const { response: errorResponse } = refreshError;

	if (!isFetchResponse(errorResponse)) {
		return false;
	}

	// 408 and 429 mean "try later", like a 5xx: they say nothing about the session
	if (errorResponse.status === 408 || errorResponse.status === 429) {
		return false;
	}

	// A proxy page (404 ingress, basic-auth 401) is no Directus refusal
	if (!isDirectusError(refreshError)) {
		return false;
	}

	return errorResponse.status >= 400 && errorResponse.status < 500;
};
