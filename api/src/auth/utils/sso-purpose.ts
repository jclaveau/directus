import { useEnv } from '@directus/env';
import { Url } from '../../utils/url.js';
import type { FlowPurpose } from '../../types/index.js';

export const FLOW_PURPOSES: FlowPurpose[] = [
	'login',
	'link',
	'register',
	'reauthenticate',
];

/**
 * Point 26 C: one redirect_uri per purpose, each its own callback.
 *
 * `toCallbackUrl('github', 'link')` →
 * `<PUBLIC_URL>/users/me/identities/github/callback`
 */
export function toCallbackUrl(
	providerName: string,
	flowPurpose: FlowPurpose,
): string {
	const callbackPaths: Record<FlowPurpose, string[]> = {
		login: ['auth', 'login', providerName, 'callback'],
		link: ['users', 'me', 'identities', providerName, 'callback'],
		register: ['users', 'register', providerName, 'callback'],
		// 160 A
		reauthenticate: ['auth', 'reauthenticate', providerName, 'callback'],
	};

	return new Url(useEnv()['PUBLIC_URL'])
		.addPath(...callbackPaths[flowPurpose])
		.toString();
}

/**
 * The signed cookie a flow keeps between its start and its callback, one per
 * purpose (point 24 A): `toFlowCookieName('oauth2', 'github', 'link')` →
 * `oauth2.github.link`.
 */
export function toFlowCookieName(
	protocolName: string,
	providerName: string,
	flowPurpose: FlowPurpose,
): string {
	return `${protocolName}.${providerName}.${flowPurpose}`;
}
