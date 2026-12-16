import { useEnv } from '@directus/env';
import { Url } from './url.js';

/** A staff mail's /admin page, linked only under USER_URLS_FALL_BACK_TO_ADMIN */
export function toAdminUrl(adminPath: string[]): string | null {
	const env = useEnv();

	if (env['USER_URLS_FALL_BACK_TO_ADMIN'] !== true) {
		return null;
	}

	return new Url(env['PUBLIC_URL'] as string)
		.addPath('admin', ...adminPath)
		.toString();
}

export function appendAdminViewLink(
	messageText: string,
	adminPath: string[],
): string {
	const adminUrl = toAdminUrl(adminPath);

	if (adminUrl === null) {
		return `${messageText}\n`;
	}

	return `${messageText}\n\n<a href="${adminUrl}">Click here to view.</a>\n`;
}
