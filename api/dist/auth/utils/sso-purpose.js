import { Url } from "../../utils/url.js";
import { useEnv } from "@directus/env";

//#region src/auth/utils/sso-purpose.ts
const FLOW_PURPOSES = [
	"login",
	"link",
	"register",
	"reauthenticate"
];
/**
* Point 26 C: one redirect_uri per purpose, each its own callback.
*
* `toCallbackUrl('github', 'link')` →
* `<PUBLIC_URL>/users/me/identities/github/callback`
*/
function toCallbackUrl(providerName, flowPurpose) {
	const callbackPaths = {
		login: [
			"auth",
			"login",
			providerName,
			"callback"
		],
		link: [
			"users",
			"me",
			"identities",
			providerName,
			"callback"
		],
		register: [
			"users",
			"register",
			providerName,
			"callback"
		],
		reauthenticate: [
			"auth",
			"reauthenticate",
			providerName,
			"callback"
		]
	};
	return new Url(useEnv()["PUBLIC_URL"]).addPath(...callbackPaths[flowPurpose]).toString();
}
/**
* The signed cookie a flow keeps between its start and its callback, one per
* purpose (point 24 A): `toFlowCookieName('oauth2', 'github', 'link')` →
* `oauth2.github.link`.
*/
function toFlowCookieName(protocolName, providerName, flowPurpose) {
	return `${protocolName}.${providerName}.${flowPurpose}`;
}

//#endregion
export { FLOW_PURPOSES, toCallbackUrl, toFlowCookieName };