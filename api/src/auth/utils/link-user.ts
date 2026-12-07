import { useEnv } from '@directus/env';
import { ForbiddenError } from '@directus/errors';
import type { Request } from 'express';
import getDatabase from '../../database/index.js';

/**
 * Point 4 A: the account a link started at `/users/me/identities/<provider>`
 * adds its identity to, the one of the session the request is made from.
 * Point 134 A: the session cookie's, else the account of the refresh-token
 * cookie's unexpired session, which an SDK in `cookie` mode holds alone.
 *
 * @throws ForbiddenError without a logged-in session
 */
export async function readLinkSessionUser(req: Request): Promise<string> {
	const env = useEnv();
	const sessionUser = req.accountability?.user;
	const sessionToken = req.cookies?.[env['SESSION_COOKIE_NAME'] as string];

	// A query or header token is not the browser's session: a link URL carrying
	// another account's token would add the clicker's identity to that account
	if (sessionUser && sessionToken && req.token === sessionToken) {
		return sessionUser;
	}

	const refreshToken = req.cookies?.[
		env['REFRESH_TOKEN_COOKIE_NAME'] as string
	];

	// The account comes from the browser's own cookie, never from the token
	// the request carries
	if (typeof refreshToken === 'string' && refreshToken !== '') {
		const refreshSession: { user: string } | undefined = await getDatabase()
			.select('s.user')
			.from('directus_sessions AS s')
			.join('directus_users AS u', 's.user', 'u.id')
			.where('s.token', refreshToken)
			.andWhere('s.expires', '>=', new Date())
			.andWhere('u.status', 'active')
			.first();

		if (refreshSession !== undefined) {
			return refreshSession.user;
		}
	}

	throw new ForbiddenError({
		reason: 'Linking an identity requires a logged-in session',
	});
}
