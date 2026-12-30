import { useEnv } from "@directus/env";
import { version } from "directus/version";

//#region src/core-build-id.ts
function resolveCoreBuildId() {
	const explicit = useEnv()["CACHE_BUILD_ID"];
	if (typeof explicit === "string" && explicit.length > 0) return explicit;
	return "2399026276d79f20f1c88082d9b3f63ddcdcce9b";
}

//#endregion
export { resolveCoreBuildId };