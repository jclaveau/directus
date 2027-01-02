import { createError, ErrorCode } from '../index.js';

export interface InvalidAuthProviderConfigErrorExtensions {
	provider: string;
	reason?: string;
}

export const InvalidAuthProviderConfigError = createError<
	InvalidAuthProviderConfigErrorExtensions
>(
	ErrorCode.InvalidAuthProviderConfig,
	'Invalid config.',
	503,
);
