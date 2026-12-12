import { useEnv } from "@directus/env";
import { version } from "directus/version";

//#region src/core-build-id.ts
function resolveCoreBuildId() {
	const explicit = useEnv()["CACHE_BUILD_ID"];
	if (typeof explicit === "string" && explicit.length > 0) return explicit;
	return "cb11a6ba14bd5ca53a6285093425dbf26d976bab";
}

//#endregion
export { resolveCoreBuildId };