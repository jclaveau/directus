import { useEnv } from '@directus/env';
import isUrlAllowed from './is-url-allowed.js';
import { Url } from './url.js';
import {
	toMissingPageUrlMessage,
	type UserPageUrlVarName,
} from './user-page-url-vars.js';

/**
 * The page its variable names, else the /admin page of upstream under
 * USER_URLS_FALL_BACK_TO_ADMIN.
 *
 * @throws Error when neither is set, which the boot refuses first
 */
export function toUserPageUrl(
	pageVarName: UserPageUrlVarName,
	adminPath: string[],
): Url {
	const env = useEnv();
	const pageUrl = env[pageVarName];

	if (typeof pageUrl === 'string' && pageUrl !== '') {
		return new Url(pageUrl);
	}

	if (env['USER_URLS_FALL_BACK_TO_ADMIN'] === true) { // bb-unit-only: the boot refuses neither set
		return new Url(env['PUBLIC_URL'] as string).addPath(...adminPath);
	}

	throw new Error(toMissingPageUrlMessage(pageVarName)); // bb-unit-only: the boot refuses neither set
}

/** A url the allow list holds, or the page its variable names */
export function isUrlAllowedOrUserPage(
	url: string,
	allowList: string | string[] | undefined,
	pageVarName: UserPageUrlVarName,
): boolean {
	const pageUrl = useEnv()[pageVarName];

	if (typeof pageUrl === 'string' && pageUrl !== '' && url === pageUrl) {
		return true;
	}

	return isUrlAllowed(url, allowList);
}
