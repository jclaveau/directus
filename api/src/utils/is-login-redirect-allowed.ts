import { useEnv } from '@directus/env';
import { useLogger } from '../logger/index.js';
import isUrlAllowed from './is-url-allowed.js';

/**
 * Checks if the defined redirect after successful SSO login is in the allow list
 */
export function isLoginRedirectAllowed(redirect: unknown, provider: string): boolean {
	if (!redirect) return true; // empty redirect
	if (typeof redirect !== 'string') return false; // invalid type

	const env = useEnv();
	const publicUrl = env['PUBLIC_URL'];

	if (URL.canParse(redirect) === false) {
		// 1 A: a browser reads `/\evil.io` as `//evil.io`, another host
		const isSameHostPath = URL.canParse(redirect, 'http://same.host')
			&& new URL(redirect, 'http://same.host').host === 'same.host';

		if (redirect.startsWith('//') === false && isSameHostPath) {
			// should be a relative path like `/admin/test`
			return true;
		}

		// domain without protocol `//example.com/test`
		return false;
	}

	const { protocol: redirectProtocol, hostname: redirectDomain } = new URL(redirect);

	const envKey = `AUTH_${provider.toUpperCase()}_REDIRECT_ALLOW_LIST` as const;

	if (envKey in env) {
		if (isUrlAllowed(redirect, [...(env[envKey] ?? []), publicUrl])) {
			return true;
		}
	}

	if (URL.canParse(publicUrl) === false) {
		useLogger().error('Invalid PUBLIC_URL for login redirect');
		return false;
	}

	// allow redirects to the defined PUBLIC_URL
	const { protocol: publicProtocol, hostname: publicDomain } = new URL(publicUrl);

	return `${redirectProtocol}//${redirectDomain}` === `${publicProtocol}//${publicDomain}`;
}
