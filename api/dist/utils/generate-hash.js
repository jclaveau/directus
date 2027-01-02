import { getConfigFromEnv } from "./get-config-from-env.js";
import argon2 from "argon2";

//#region src/utils/generate-hash.ts
const ARGON2_DEFAULT_COSTS = {
	memoryCost: 65536,
	timeCost: 3,
	parallelism: 4
};
function getHashOptions() {
	const argon2HashConfigOptions = getConfigFromEnv("HASH_", { omitPrefix: "HASH_RAW" });
	if ("associatedData" in argon2HashConfigOptions) argon2HashConfigOptions["associatedData"] = Buffer.from(argon2HashConfigOptions["associatedData"]);
	return {
		...ARGON2_DEFAULT_COSTS,
		...argon2HashConfigOptions
	};
}
function generateHash(stringToHash) {
	return argon2.hash(stringToHash, getHashOptions());
}

//#endregion
export { generateHash, getHashOptions };