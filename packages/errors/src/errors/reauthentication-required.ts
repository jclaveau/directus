import { createError, ErrorCode } from '../index.js';

/**
 * 156 A: an own account's sensitive write needs a session that proved its
 * user lately
 */
export const ReauthenticationRequiredError = createError(
	ErrorCode.ReauthenticationRequired,
	'Confirm it is you again first.',
	403,
);
