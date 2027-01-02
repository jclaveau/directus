import { listAuthProviderNames } from "../../utils/list-auth-provider-names.js";
import { useEnv } from "@directus/env";
import formatTitle from "@directus/format-title";

//#region src/auth/utils/provider-labels.ts
function readProviderVar(providerName, varSuffix) {
	return useEnv()[`AUTH_${providerName.toUpperCase()}_${varSuffix}`];
}
/** The names of `AUTH_PROVIDERS` logging in with a password */
function listPasswordProviderNames() {
	return listAuthProviderNames().filter((providerName) => {
		return readProviderVar(providerName, "PROTOCOL") === "password";
	});
}
/** What a message calls a provider: its `AUTH_<P>_LABEL`, else its name */
function toProviderLabel(providerName) {
	const providerLabel = readProviderVar(providerName, "LABEL");
	return typeof providerLabel === "string" && providerLabel !== "" ? providerLabel : formatTitle(providerName);
}
/**
* `['google', 'email']` → `Google or a password`, in fr `Google ou un mot de
* passe`
*/
function describeProviders(providerNames, mailLanguage = "en") {
	const passwordProviderNames = listPasswordProviderNames();
	const { passwordLabel, lastSeparator } = {
		en: {
			passwordLabel: "a password",
			lastSeparator: " or "
		},
		fr: {
			passwordLabel: "un mot de passe",
			lastSeparator: " ou "
		}
	}[mailLanguage];
	const providerLabels = providerNames.map((providerName) => {
		return passwordProviderNames.includes(providerName) ? passwordLabel : toProviderLabel(providerName);
	});
	const lastLabel = providerLabels.pop() ?? "";
	return providerLabels.length > 0 ? `${providerLabels.join(", ")}${lastSeparator}${lastLabel}` : lastLabel;
}

//#endregion
export { describeProviders, listPasswordProviderNames, toProviderLabel };