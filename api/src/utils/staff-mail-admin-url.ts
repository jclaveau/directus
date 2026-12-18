import { useEnv } from '@directus/env';
import { Url } from './url.js';

/** A staff mail's /admin page, linked only under USER_URLS_FALL_BACK_TO_ADMIN */
export function toStaffMailAdminUrl(adminPath: string[]): string | null {
	const env = useEnv();

	if (env['USER_URLS_FALL_BACK_TO_ADMIN'] !== true) {
		return null;
	}

	return new Url(env['PUBLIC_URL'] as string)
		.addPath('admin', ...adminPath)
		.toString();
}
