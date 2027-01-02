import type { DirectusError } from '@directus/types/sdk';

/**
 * A type guard to check if an error is a Directus API error
 */
export function isDirectusError<R = Response>(error: unknown): error is DirectusError<R> {
	return (
		typeof error === 'object' &&
		error !== null &&
		'errors' in error &&
		Array.isArray(error.errors) &&
		typeof error.errors[0] === 'object' &&
		error.errors[0] !== null &&
		'message' in error.errors[0] &&
		typeof error.errors[0].extensions === 'object' &&
		error.errors[0].extensions !== null &&
		'extensions' in error.errors[0] &&
		'code' in error.errors[0].extensions
	);
}
