import { useEnv } from '@directus/env';
import { ForbiddenError } from '@directus/errors';
import type { Request } from 'express';

/**
 * Point 4 A: the account a link started at `/users/me/identities/<provider>`
 * adds its identity to, the one of the session the request is made from.
 *
 * @throws ForbiddenError without a logged-in session
 */
export function readLinkSessionUser(req: Request): string {
	const sessionUser = req.accountability?.user;
	const sessionToken = req.cookies?.[useEnv()['SESSION_COOKIE_NAME'] as string];

	// A query or header token is not the browser's session: a link URL carrying
	// another account's token would add the clicker's identity to that account
	if (!sessionUser || !sessionToken || req.token !== sessionToken) {
		throw new ForbiddenError({
			reason: 'Linking an identity requires a logged-in session',
		});
	}

	return sessionUser;
}
