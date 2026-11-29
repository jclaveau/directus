import { useEnv } from '@directus/env';
import { Url } from '../../utils/url.js';
import type { IdentityPurpose } from '../../types/index.js';

export const IDENTITY_PURPOSES: IdentityPurpose[] = ['login', 'link', 'register'];

/**
 * Point 26 C: one redirect_uri per purpose, each its own callback.
 *
 * `toCallbackUrl('github', 'link')` →
 * `<PUBLIC_URL>/users/me/identities/github/callback`
 */
export function toCallbackUrl(
	providerName: string,
	identityPurpose: IdentityPurpose,
): string {
	const callbackPaths: Record<IdentityPurpose, string[]> = {
		login: ['auth', 'login', providerName, 'callback'],
		link: ['users', 'me', 'identities', providerName, 'callback'],
		register: ['users', 'register', providerName, 'callback'],
	};

	return new Url(useEnv()['PUBLIC_URL'])
		.addPath(...callbackPaths[identityPurpose])
		.toString();
}

/**
 * The signed cookie a flow keeps between its start and its callback, one per
 * purpose: `toFlowCookieName('oauth2', 'github', 'link')` →
 * `oauth2.github.link`, the login's stays `oauth2.github`.
 */
export function toFlowCookieName(
	driverPrefix: string,
	providerName: string,
	identityPurpose: IdentityPurpose,
): string {
	return identityPurpose === 'login'
		? `${driverPrefix}.${providerName}`
		: `${driverPrefix}.${providerName}.${identityPurpose}`;
}
