import type { SsoPrompt } from '@directus/extensions-sdk/scalabus';

/**
 * The authorize params a start's prompt asks: `true` consent, 92 A `'none'`
 * no screen, the login hint naming the account the provider logs in; no
 * prompt asks none, so a provider config's own stays (2 A)
 */
export function toPromptParams(prompt: SsoPrompt, loginHint?: string) {
	const promptByAsked = { true: 'consent', none: 'none' };

	return {
		...(prompt !== false && { prompt: promptByAsked[`${prompt}`] }),
		...(loginHint !== undefined && { login_hint: loginHint }),
	};
}
