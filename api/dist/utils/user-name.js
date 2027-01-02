import { findPrimaryIdentifier } from "@directus/utils";

//#region src/utils/user-name.ts
function userName(user) {
	if (!user) return "Unknown User";
	if (user.first_name && user.last_name) return `${user.first_name} ${user.last_name}`;
	if (user.first_name) return user.first_name;
	return findPrimaryIdentifier(user.emails ?? [], user.identities ?? []) ?? "Unknown User";
}

//#endregion
export { userName };