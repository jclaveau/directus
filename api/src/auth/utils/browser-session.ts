import { useEnv } from '@directus/env';
import { ForbiddenError } from '@directus/errors';
import type { Request } from 'express';
import getDatabase from '../../database/index.js';
import {
	createDefaultAccountability,
} from '../../permissions/utils/create-default-accountability.js';
import { refuseStaleReauthentication } from './reauthentication.js';

export const LINK_SESSION_REFUSAL
	= 'Linking an identity requires a logged-in session';

/** The browser's own session: its token, and the user it is of */
export type BrowserSession = {
	user: string;
	token: string;
};

/**
 * Point 4 A: the account a link started at `/users/me/identities/<provider>`
 * adds its identity to, the one of the session the request is made from.
 *
 * 157 A: the session must have proved its user within REAUTHENTICATION_TTL.
 *
 * @throws ForbiddenError without a logged-in session
 * @throws ReauthenticationRequiredError when the session proved nothing lately
 */
export async function readProvenLinkUser(req: Request): Promise<string> {
	return (await readProvenLinkSession(req)).user;
}

/**
 * The session a link starts from, once it proved its user within
 * REAUTHENTICATION_TTL (157 A); its login is the one the callback asks (451 A).
 *
 * @throws ForbiddenError without a logged-in session
 * @throws ReauthenticationRequiredError when the session proved nothing lately
 */
export async function readProvenLinkSession(
	req: Request,
): Promise<BrowserSession> {
	const browserSession = await readBrowserSession(req, LINK_SESSION_REFUSAL);

	await refuseStaleReauthentication(getDatabase(), {
		...createDefaultAccountability(),
		user: browserSession.user,
		session: browserSession.token,
	}, [browserSession.user]);

	return browserSession;
}

/**
 * The session a browser flow starts from (a link, a reauthenticate). Point
 * 134 A: the session cookie's, else the refresh-token cookie's unexpired
 * session of an active user, which an SDK in `cookie` mode holds alone.
 *
 * @throws ForbiddenError naming `refusalReason` without a logged-in session
 */
export async function readBrowserSession(
	req: Request,
	refusalReason: string,
): Promise<BrowserSession> {
	const env = useEnv();
	const sessionUser = req.accountability?.user;
	const sessionCookie = req.cookies?.[env['SESSION_COOKIE_NAME'] as string];
	const sessionToken = req.accountability?.session;

	// A query or header token is not the browser's session: a link URL carrying
	// another account's token would add the clicker's identity to that account
	if (sessionUser && sessionToken && sessionCookie && req.token === sessionCookie) {
		return { user: sessionUser, token: sessionToken };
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
			return { user: refreshSession.user, token: refreshToken };
		}
	}

	throw new ForbiddenError({ reason: refusalReason });
}
