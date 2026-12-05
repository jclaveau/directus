import { EMAIL_IDENTITY_KIND } from "../auth/utils/user-identities.js";
import { getAuthProviders } from "./get-auth-providers.js";
import formatTitle from "@directus/format-title";
import { systemFieldRows } from "@directus/system-data";

//#region src/utils/get-field-system-rows.ts
function getSystemFieldRowsWithAuthProviders() {
	return systemFieldRows.map((systemField) => {
		if (systemField.collection === "directus_user_identities" && systemField.field === "kind") {
			if (!systemField.options) systemField.options = {};
			systemField.options["choices"] = [{
				text: "$t:email",
				value: EMAIL_IDENTITY_KIND
			}, ...getAuthProviders().filter(({ protocol }) => protocol !== "password").map(({ name }) => ({
				text: formatTitle(name),
				value: name
			}))];
		}
		return systemField;
	});
}

//#endregion
export { getSystemFieldRowsWithAuthProviders };